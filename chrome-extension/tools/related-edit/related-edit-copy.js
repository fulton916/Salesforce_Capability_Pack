// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Edit a related list", copy a value from the parent record: the tick boxes and the "Copy from the parent" box.
// It only reads, and hands the editor WAITING changes (editor.applyCopy): saving stays the editor's Review, preview and confirmation.
// The rules are in related-edit-copy-logic.js. Org text goes onto the page with textContent only.
import { sameValue } from "../../shared/org-write.js";
import { recordTypeFor, initialInput, picklistChoices, browserZone } from "../../shared/field-edit-logic.js";
import { readPicklistUi } from "../../shared/field-edit-read.js";
import { readEditedRows, readParentValues, readOwner, readNames } from "./related-edit-read.js";
import {
  buildCandidates, judgeCandidates, parentNames, readNamesFor, planRow, summarize, previewLines, fillButtonText, filledSentences, typedLine, groupRefused, oneLine, codeLabel, isEmpty, shortLabel,
} from "./related-edit-copy-logic.js";
import { buildColumns, cellText, rowLabel, judgeEdited, referenceIds, errorWords, EMPTY_WORD } from "./related-edit-logic.js";

const key15 = (id) => String(id).slice(0, 15);
const SKIP_WHY = {
  changed: "changed in Salesforce since this page read it: press Refresh to read the list again (if changes are waiting, save them first: Refresh asks to discard them)",
  gone: "no longer in this list (it was deleted, or you can no longer see it)",
  moved: "moved to another record",
};

/** `deps`: { el, $, getState() (the page's state), editor, redraw() (draws the table again), locale, timeZone }. */
export function createCopier({ el, $, getState, editor, redraw, locale, timeZone = browserZone() }) {
  const ticked = new Set();
  let listKey = "", seq = 0;
  let panel = null; // what was read when the box was opened: {token, loading, error, parent, offered, refused, names}
  let choice = null; // what was read for the chosen item: {id, loading, error, fresh, ui}

  const active = () => editor.isActive() && !!getState().entry;
  const parentKind = () => getState().parent?.object.label || "parent record";
  const shownRows = () => getState().rows;
  const labelOfRow = (row) => rowLabel(row, getState().columns, getState().describe.fields);
  const item = () => panel?.offered?.find((i) => i.id === choice?.id) || null;
  const fillBox = (box, ...kids) => box.replaceChildren(...kids.filter(Boolean)); // a real page would print a missing part as the word "null"

  // ---------- ticks ----------
  const boxes = new Map(); // row Id -> its tick box, as last drawn
  let headBox = null;
  function paintTicks() {
    for (const [id, box] of boxes) { box.checked = ticked.has(id); box.closest("tr")?.classList.toggle("ticked", box.checked); }
    const n = ticked.size, total = shownRows().length;
    if (headBox) { headBox.checked = !!total && n === total; headBox.indeterminate = n > 0 && n < total; }
    $("#tickCount").textContent = `${n} of ${total} row${total === 1 ? "" : "s"} ticked`;
    $("#tickAll").textContent = `Tick all shown (${total})`;
    $("#tickAll").disabled = !total || n === total;
    $("#tickNone").disabled = !n;
  }
  function setTicks(ids, on) {
    for (const id of ids) if (on) ticked.add(id); else ticked.delete(id);
    paintTicks(); renderPreview();
  }
  const setAll = (on) => setTicks(shownRows().map((r) => r.Id), on);
  const hit = (box) => el("label", { class: "tickhit" }, box); // the click target around the small box
  /** The header cell of the tick column, or null while changes are off or the list has no rows (then there is no column). */
  function tickHead() {
    boxes.clear(); headBox = null;
    if (!active() || !shownRows().length) return null;
    headBox = el("input", { type: "checkbox", "aria-label": "Tick all shown rows", title: "Tick all shown rows" });
    headBox.addEventListener("change", () => setAll(headBox.checked));
    return el("th", { scope: "col", class: "tick" }, hit(headBox));
  }
  function tickCell(row) {
    const box = el("input", { type: "checkbox", "aria-label": `Tick ${labelOfRow(row)}` });
    box.addEventListener("change", () => setTicks([row.Id], box.checked));
    boxes.set(row.Id, box);
    return el("td", { class: "tick" }, hit(box));
  }

  // ---------- the box ----------
  function closePanel() {
    seq++; panel = null; choice = null;
    $("#copyBody").hidden = true; $("#copyBody").replaceChildren();
    $("#copyOpen").setAttribute("aria-expanded", "false");
  }
  function reset() { ticked.clear(); closePanel(); }
  /** After the table was drawn: show the box or not, and drop what belongs to another list or an older read. */
  function draw() {
    const box = $("#copyBox"), s = getState();
    box.hidden = !active() || !s.rows.length;
    if (!active()) { reset(); return; }
    const key = `${s.parent.id}|${s.entry.id}`;
    if (key !== listKey) { reset(); listKey = key; }
    for (const id of [...ticked]) if (!s.byId.has(id)) ticked.delete(id);
    if (panel && panel.token !== s.token) closePanel();
    $("#copyHead").textContent = `Copy from the parent ${parentKind()}`;
    $("#copyOpen").textContent = panel ? "Close" : `Copy from the ${parentKind()}\u2026`;
    paintTicks(); renderPreview();
  }

  const failure = (e) => (e?.plain ? e.plain : `${errorWords(e).message} Nothing can be copied until this is read.`);

  async function openPanel() {
    if (panel) { closePanel(); draw(); return; }
    const s = getState(), my = ++seq, token = s.token;
    panel = { token, loading: true };
    renderPanel(); draw();
    const stale = () => my !== seq || getState().token !== token || !active();
    try {
      const candidates = buildCandidates({ parentFields: s.parent.describe.fields, childFields: s.describe.fields, linkField: s.parentField, parentName: parentKind(), childName: s.describe.label || s.object });
      const names = parentNames(candidates.items);
      const parent = names.length ? await readParentValues(s.api, s.parent.object.name, s.parent.id, names) : {};
      if (stale()) return;
      const known = new Map(s.names);
      let owner = null, objects = [];
      if (candidates.items.some((i) => i.to?.type === "reference")) {
        objects = (await s.api.describeGlobal()).sobjects || [];
        if (candidates.items.some((i) => i.kind === "owner") && parent.OwnerId) {
          owner = await readOwner(s.api, parent.OwnerId, s.object);
          if (owner.name) known.set(key15(parent.OwnerId), owner.name);
        }
        const others = candidates.items.filter((i) => i.kind === "field" && i.to.type === "reference").map((i) => parent[i.from.name]).filter(Boolean);
        for (const [k, v] of await readNames(s.api, others)) known.set(k, v);
      }
      if (stale()) return;
      const objectOf = (id) => objects.find((o) => o.keyPrefix === String(id).slice(0, 3))?.name;
      const judged = judgeCandidates(candidates, parent, { parentName: parentKind(), childName: s.describe.label || s.object, objectOf, owner });
      panel = { token, loading: false, parent, ...judged, names: known };
    } catch (e) {
      if (stale()) return;
      panel = { token, loading: false, error: failure(e) };
    }
    renderPanel();
  }

  /** The box's fixed parts: the choice of what to copy, the place of the preview and the reasons. */
  function renderPanel() {
    const body = $("#copyBody");
    if (!panel) { body.hidden = true; body.replaceChildren(); return; }
    body.hidden = false;
    $("#copyOpen").setAttribute("aria-expanded", "true");
    if (panel.loading) { body.replaceChildren(el("p", { class: "hint", role: "status", text: `Reading the values of this ${parentKind()}\u2026` })); return; }
    if (panel.error) { body.replaceChildren(el("p", { class: "error", role: "alert", text: panel.error })); return; }
    const groups = [["Addresses", (i) => i.kind === "address"], ["Owner", (i) => i.kind === "owner"], ["Same field on both", (i) => i.kind === "field" || i.kind === "location"]];
    const select = el("select", { id: "copyWhat" }, el("option", { value: "", text: panel.offered.length ? "Choose what to copy\u2026" : "Nothing can be copied to these rows" }),
      ...groups.map(([label, fits]) => {
        const some = panel.offered.filter(fits);
        return some.length ? el("optgroup", { label }, ...some.map((i) => el("option", { value: i.id, text: i.empty ? `${i.label} (empty on the ${parentKind()})` : i.label }))) : null;
      }));
    select.value = choice?.id || "";
    select.disabled = !panel.offered.length;
    select.addEventListener("change", () => choose(select.value));
    const why = groupRefused(panel.refused);
    fillBox(body,
      el("div", { class: "inputrow" }, el("label", { for: "copyWhat", text: "What to copy" }), select),
      ...panel.refused.filter((r) => r.failed).map((r) => el("p", { class: "error", role: "alert", text: `${r.label} is not offered. ${r.why}` })), // never only in the folded list
      el("div", { id: "copyPreview" }),
      why.length ? el("details", { class: "copywhy" }, el("summary", { text: `Why some fields are not offered (${panel.refused.length})` }),
        el("ul", {}, ...why.map(([reason, labels]) => el("li", {}, el("strong", { text: reason }), el("span", { text: ` ${labels.join(", ")}` }))))) : null);
    renderPreview();
  }

  /** Read what the chosen item needs: the shown rows as Salesforce has them now and, for a picklist, what each record type allows. */
  async function choose(id) {
    choice = id ? { id, loading: true } : null;
    const s = getState(), my = ++seq, token = s.token;
    renderPreview();
    const it = item();
    if (!it) return;
    const stale = () => my !== seq || getState().token !== token || !active();
    const failed = `Salesforce could not read what these rows hold now, so nothing is counted and nothing can be filled.`;
    try {
      const ids = shownRows().map((r) => r.Id);
      const names = [...new Set(["Id", "SystemModstamp", s.parentField, ...readNamesFor(it)])];
      const fresh = await readEditedRows(s.api, s.object, ids, names, failed);
      if (stale()) return;
      const ui = new Map();
      const picks = it.parts.filter((p) => !p.code && (p.dst.type === "picklist" || p.dst.type === "multipicklist"));
      for (const p of picks) {
        for (const rt of new Set(shownRows().map(recordTypeFor))) {
          const got = await readPicklistUi(s.api, s.object, rt, p.dst.name);
          if (!got) throw Object.assign(new Error("picklist"), { plain: `Salesforce did not say which values ${p.dst.label} allows, so nothing is counted and nothing can be filled.` });
          ui.set(`${rt}|${p.dst.name}`, got);
        }
      }
      // names of the records the rows point to now, for a lookup or the owner
      const refs = it.parts.filter((p) => p.dst.type === "reference").flatMap((p) => [...fresh.values()].map((r) => r[p.dst.name]).filter(Boolean));
      const found = refs.length ? await readNames(s.api, [...new Set(refs)]) : new Map();
      if (stale()) return;
      for (const [k, v] of found) panel.names.set(k, v);
      choice = { id, loading: false, fresh, ui };
    } catch (e) {
      if (stale()) return;
      choice = { id, loading: false, error: failure(e) };
    }
    renderPreview();
  }

  // ---------- what would happen ----------
  /** planRow for every ticked row, from what `choose` read and the changes waiting now. */
  function plan() {
    const s = getState(), it = item(), fieldsByName = new Map(s.describe.fields.map((f) => [f.name, f]));
    const rows = shownRows().filter((r) => ticked.has(r.Id));
    // the same rule as before a Review: a row that changed since the page read it (the stamp differs), was moved or is gone is not touched
    const verdict = judgeEdited({ ids: rows.map((r) => r.Id), rows: s.byId, fresh: choice.fresh, columns: s.columns, parentField: s.parentField, parentId: s.parent.id, names: s.names, locale, timeZone });
    const leftOut = new Map(verdict.left.map((l) => [l.id, l.kind]));
    return rows.map((row) => {
      const base = { id: row.Id, name: labelOfRow(row), row };
      const fresh = choice.fresh.get(key15(row.Id)), left = leftOut.get(row.Id);
      if (left || !fresh) return { ...base, status: "skip", why: SKIP_WHY[left || "gone"], cells: [] };
      const stored = (name) => fresh[name] ?? null, pending = (name) => editor.pendingOf(row.Id, name);
      const choices = (f, controllerValue) => picklistChoices(f, { ui: choice.ui.get(`${recordTypeFor(row)}|${f.name}`), fieldsByName, controllerValue }).choices;
      return { ...base, stored, pending, ...planRow(it, { stored, pending, choices, same: sameValue }) };
    });
  }

  /** How a value of a field reads. `held`: the row's other values (a state code is named by its country). */
  function shown(f, value, held) {
    if (isEmpty(value)) return "";
    const s = getState();
    if (f.type === "picklist" && f.controllerName) return codeLabel(f, value, s.describe.fields.find((x) => x.name === f.controllerName), held?.(f.controllerName));
    if (f.type === "reference") return panel.names.get(key15(value)) || String(value);
    return cellText({ key: f.name, field: f }, { [f.name]: value }, { locale, timeZone, names: panel.names }).text;
  }
  /** What the row holds now for this item, as one line (waiting changes counted). */
  function rowNow(it, r) {
    const held = (name) => { const p = r.pending(name); return p ? p.value : r.stored(name); };
    return oneLine(it.parts.map((p) => {
      const v = shown(p.dst, held(p.dst.name), held);
      return v || (p.dstText && isEmpty(r.stored(p.dst.name)) ? held(p.dstText.name) : ""); // text left over: only where no code is stored
    }));
  }
  /** What the row would hold after the copy. */
  const heldAfter = (r) => (name) => { const c = r.cells.find((x) => x.field.name === name); if (c) return c.value; const p = r.pending(name); return p ? p.value : r.stored(name); };
  const columnLabel = (f) => getState().columns.find((c) => c.key === f.name)?.label || f.label || f.name;
  /** The changes the person typed that this copy replaces or removes (read before the copy: after it they are gone). */
  const typedChanges = (sum) => [...sum.fill, ...sum.replace, ...sum.remove].flatMap((r) => r.cells.filter((c) => c.typed).map((c) => ({
    name: r.name, label: columnLabel(c.field), was: r.pending(c.field.name).display || EMPTY_WORD, now: c.label || shown(c.field, c.value, heldAfter(r)) || EMPTY_WORD, removed: c.drop,
  })));

  function parentBlock(it) {
    const s = getState(), lines = it.values.map((x) => {
      const value = x.value === null ? "" : x.code ? x.text : x.dst.type === "reference" ? panel.names.get(key15(x.value)) || String(x.value) : cellText({ key: x.src.name, field: x.src }, { [x.src.name]: x.value }, { locale, timeZone, names: panel.names }).text;
      const text = x.value === null ? `${EMPTY_WORD}: rows that have one lose it` : x.code && x.text !== x.value ? `${value} (${x.value})` : value;
      return [it.kind === "address" ? x.role.replace(/([a-z])([A-Z])/, "$1 $2").replace("Postal Code", "Postal code") : shortLabel(x.src), text];
    });
    return el("div", { class: "copyfrom" },
      el("p", { class: "copyhead", text: `On ${s.parent.name} (${parentKind()}):` }),
      el("dl", {}, ...lines.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })])),
      it.empty ? el("p", { class: "copyempty", text: `${shortLabel(it.from)} is empty on this ${parentKind()}. Copying it EMPTIES ${shortLabel(it.to)} on the rows that have a value.` }) : null);
  }

  function renderPreview() {
    const box = document.getElementById("copyPreview");
    if (!box) return;
    if (!choice || !panel || panel.loading || panel.error) { box.replaceChildren(); return; }
    if (choice.loading) { box.replaceChildren(el("p", { class: "hint", role: "status", text: "Reading what the rows hold now\u2026" })); return; }
    if (choice.error) { box.replaceChildren(el("p", { class: "error", role: "alert", text: choice.error })); return; }
    const it = item();
    if (!it) { box.replaceChildren(); return; }
    if (!ticked.size) { box.replaceChildren(parentBlock(it), el("p", { class: "hint", role: "status", text: "Tick the rows to fill (the boxes at the left of the table) to see what would be replaced." })); return; }
    const sum = summarize(plan()), typed = typedChanges(sum);
    const button = sum.toFill || sum.remove.length ? el("button", { type: "button", class: "primary", id: "copyFill", text: fillButtonText(sum, { empty: it.empty, label: shortLabel(it.to) }) }) : null;
    if (button) { button.disabled = editor.busy(); button.addEventListener("click", fill); }
    fillBox(box,
      parentBlock(it),
      el("p", { class: "copyhead", role: "status", text: `Of the ${sum.ticked} ticked row${sum.ticked === 1 ? "" : "s"}, counting your waiting changes:` }),
      el("ul", { class: "copycounts" }, ...previewLines(sum, { empty: it.empty }).map((t) => el("li", { text: t }))),
      sum.replace.length ? el("details", { class: "copylist", open: true }, el("summary", { text: it.empty ? "What gets removed" : "What gets replaced" }),
        el("ul", {}, ...sum.replace.map((r) => el("li", {}, el("strong", { text: r.name }), ` now has: ${rowNow(it, r)}`)))) : null,
      typed.length ? el("details", { class: "copylist", open: true }, el("summary", { text: "Changes you typed that this replaces or removes" }),
        el("ul", {}, ...typed.map((t) => el("li", { text: typedLine(t) })))) : null,
      sum.skip.length ? el("details", { class: "copylist", open: true }, el("summary", { text: "Skipped, and why" }),
        el("ul", {}, ...sum.skip.map((r) => el("li", {}, el("strong", { text: r.name }), `: ${r.why}.`)))) : null,
      button || el("p", { class: "hint", text: "Nothing to fill in the ticked rows." }));
  }

  // ---------- fill: waiting changes only ----------
  function entryFor(cell, held) {
    const f = cell.field;
    let value = cell.value ?? null;
    if (value !== null && f.type === "multipicklist") value = String(value).split(";").filter(Boolean);
    else if (value !== null && typeof value === "number") value = String(value);
    else if (value !== null && f.type === "datetime") value = new Date(String(value).replace(/([+-]\d\d)(\d\d)$/, "$1:$2")).toISOString(); // as a typed date and time is kept
    const display = value === null ? "" : cell.label || shown(f, Array.isArray(value) ? value.join(";") : value, held);
    const stored = Array.isArray(value) ? value.join(";") : String(value ?? "");
    const input = f.type === "reference" ? (value === null ? null : { id: value, name: display, objectLabel: "" }) : initialInput(f, cell.value ?? null, { timeZone });
    return { name: f.name, label: columnLabel(f), type: f.type, value, display, stored: (f.type === "picklist" || f.type === "reference") && stored !== display ? stored : "", note: "", input, fromCopy: true };
  }

  function fill() {
    const s = getState(), it = item();
    if (!it || !choice?.fresh || editor.busy() || !active()) return;
    const results = plan(), sum = summarize(results);
    if (!sum.toFill && !sum.remove.length) return;
    const typed = typedChanges(sum); // before applyCopy, which replaces them
    const changes = [], used = new Set(sum.toFill ? it.parts.map((p) => p.dst.name) : []); // only removing: no column is added
    for (const r of [...sum.fill, ...sum.replace, ...sum.remove]) {
      const held = heldAfter(r);
      for (const cell of r.cells) {
        used.add(cell.field.name);
        changes.push(cell.drop ? { rowId: r.id, name: cell.field.name, drop: true } : { rowId: r.id, name: cell.field.name, entry: entryFor(cell, held) });
      }
    }
    // Every filled cell must be visible: fields that are not columns yet become added columns. Their values come from the read made for this
    // copy, and only they are put on the rows: each row keeps the values and the change stamp the page read, so Review still notices a row
    // that someone else changed.
    const have = new Set(s.columns.map((c) => c.key));
    const added = [...used].filter((n) => !have.has(n));
    const extra = [...s.extra.filter((n) => !added.includes(n)), ...added];
    const columns = buildColumns(s.info, s.describe.fields, { extra, parentField: s.parentField });
    const onRows = [...new Set([...added, ...columns.map((c) => c.controller).filter(Boolean)])];
    for (const row of s.rows) {
      const fresh = choice.fresh.get(key15(row.Id));
      for (const n of onRows) if (fresh && !(n in row)) row[n] = fresh[n] ?? null;
    }
    for (const id of referenceIds(s.rows, columns)) { const name = panel.names.get(key15(id)); if (name) s.names.set(key15(id), name); }
    for (const c of changes) if (c.entry?.type === "reference" && c.entry.value) s.names.set(key15(c.entry.value), c.entry.display);
    if (!editor.applyCopy(changes, filledSentences(sum, { what: it.label, parentName: s.parent.name, typed }))) return;
    s.extra = extra; s.columns = columns;
    seq++; choice = null;
    redraw();
    renderPanel();
    const first = it.parts[0].dst.name;
    document.querySelector(`#gridBody tr.ticked td[data-col="${first}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    editor.toStatus();
  }

  // ---------- the fixed buttons ----------
  $("#tickAll").addEventListener("click", () => setAll(true));
  $("#tickNone").addEventListener("click", () => setAll(false));
  $("#copyOpen").addEventListener("click", openPanel);

  return { tickHead, tickCell, draw, reset, refresh: () => { if (panel && panel.token === getState().token && active()) renderPreview(); } };
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Edit a related list", changing values. The only file of this tool that sends anything (through planUpdate and the shared panel, both in shared/):
// everything else here is the page. Works only while "Allow changes to Salesforce" is on and the object may be changed (canChangeObject);
// with the switch off nothing here draws an edit cell or a Review button. The rules for one field and the reads for its input are in
// shared/field-edit-logic.js and shared/field-edit-read.js; the pure parts of this page are in related-edit-logic.js.
// Org text goes onto the page with textContent only. Nothing is stored: pending changes live in this page until saved, undone or closed.
import { readAllowChanges, watchAllowChanges } from "../../shared/menu-settings.js";
import { canChangeObject, planUpdate, sameValue, WriteError } from "../../shared/org-write.js";
import { mountChangePanel, clipPair, hideUnlessAllowed } from "../../shared/change-panel.js";
import {
  inputKind, readInput, initialInput, longTextCount, numberHint, picklistChoices, recordTypeFor, dependentWarnings, refusalWords, wallToInstant, zoneLabel, browserZone, DESCRIBE_NOTE, picklistLabels,
} from "../../shared/field-edit-logic.js";
import { readPicklistUi, readLookup } from "../../shared/field-edit-read.js";
import { readEditedRows } from "./related-edit-read.js";
import {
  cellText, cellMode, EMPTY_WORD, planChanges, pendingCounts, pendingHeading, changedSinceAll, sentFromPlan, statusAfterSwitchOff, rowLabel, judgeEdited, recheckNames, leftOutSentence, showsNameColumn, errorWords,
  HELP, FOOTER_ON, SWITCHED_OFF_NOTE, SWITCHED_OFF_SAVING_NOTE, NOT_SENT_OFF_NOTE, OFF_AFTER_SAVE_NOTE, REREAD_NOTE, ALTERED_NOTE, SAVED_READING_NOTE, SAVED_NOT_READ_NOTE, OFF_NOTES,
} from "./related-edit-logic.js";

const key15 = (id) => String(id).slice(0, 15);
const textOf = (v) => (Array.isArray(v) ? v.join(";") : v === null || v === undefined ? "" : String(v));

/** `deps`: { el, $, getState() -> {api, token, object, describe, columns, rows, byId, names}, rerender(), reload() -> promise (reads the list again, true when it was read), onPending() (the waiting changes were drawn again), locale, timeZone }. */
export function createEditor({ el, $, getState, rerender, reload, onPending = () => {}, locale, timeZone = browserZone() }) {
  let allowed = false, objectCheck = { ok: false }, fields = [], byName = new Map(), listKey = "";
  const pending = new Map(); // row Id -> Map(field API name -> {name, label, type, value, display, stored, note, input})
  const refused = new Map(); // row Id -> {general: [sentences], byField: Map(field -> [sentences])}
  const leftOut = new Map(); // row Id -> why the row was left out of the last review (changed in Salesforce since the page read it, or gone)
  const cellUi = new Map(), rowUi = new Map(), picklists = new Map();
  let saving = false, mounted = null, open = null, after = null, status = [], warnToken = 0, lastSave = "";
  let rev = 0, reviewing = false, reviewOpen = false, switchSeq = 0, prepSeq = 0;
  const say = (t) => { $("#editLive").textContent = ""; setTimeout(() => { $("#editLive").textContent = t; }, 30); };
  const active = () => allowed && objectCheck.ok;
  const usable = (n) => !!n && n.isConnected && !n.disabled && !n.inert && !n.closest("[inert]") && n.checkVisibility?.() !== false;
  const focusIf = (n) => { if (!usable(n)) return false; n.focus(); return document.activeElement === n; };
  const lost = () => { const a = document.activeElement; return !a || a === document.body || !usable(a); };
  /** Focus on the status box, and its first sentence in view below the sticky header (the CSS keeps the header's room free when scrolling).
   *  focus() alone does not scroll for a box that is inside the window but behind the header; a tall box is shown from its start. */
  const toStatus = () => {
    const box = $("#editStatus");
    if (!usable(box)) return false;
    box.focus({ preventScroll: true });
    box.scrollIntoView?.({ block: box.offsetHeight > globalThis.innerHeight / 2 ? "start" : "nearest" });
    return document.activeElement === box;
  };
  const cellKey = (rowId, name) => `${rowId}|${name}`;
  const rowPending = (id) => pending.get(id);
  const colOf = (name) => getState().columns.find((c) => c.key === name);
  const labelOfRow = (id) => { const s = getState(), r = s.byId.get(id); return r ? rowLabel(r, s.columns, fields) : id; };
  const cellValue = (x, row) => { const s = getState(), col = colOf(x.field); return col ? cellText(col, { ...row, [col.key]: x.old }, { locale, timeZone, names: s.names }) : null; }; // `row`: the old state code is named by the row's country

  // ---------- the switch and the object ----------
  async function readSwitch() { const t = ++switchSeq, v = await readAllowChanges(); if (t === switchSeq) allowed = v; } // an older answer never replaces a newer one
  let footerOff = "";
  async function init() {
    footerOff = $("#footer").textContent;
    await readSwitch();
    await hideUnlessAllowed($("#review"));
    watchAllowChanges(async () => {
      const was = allowed;
      await readSwitch(); // never from the event's own value
      const hadUi = !!(open || pendingCounts(pending).cells || mounted || saving || reviewing);
      if (was && !allowed) {
        const unused = reviewOpen;
        closeEditor(); rev++; reviewOpen = false;
        if (saving) status = [SWITCHED_OFF_SAVING_NOTE]; // a save under way may still finish: the panel stays, and its true result is shown when it ends
        else { pending.clear(); refused.clear(); leftOut.clear(); if (unused) { mounted?.destroy(); mounted = null; } status = after && !after.result ? [SAVED_READING_NOTE, OFF_AFTER_SAVE_NOTE] : statusAfterSwitchOff(status, lastSave); if (status.length > 1) lastSave = status[0]; }
      }
      if (!was && allowed) status = status.filter((t) => !OFF_NOTES.includes(t));
      if (was !== allowed) { await rerender(); if (!allowed && hadUi) { showStatus(); if (lost()) toStatus(); } }
    });
    addEventListener("beforeunload", (e) => { if (pendingCounts(pending).cells) { e.preventDefault(); e.returnValue = ""; } });
    $("#review").addEventListener("click", review);
    $("#discardAll").addEventListener("click", discardAll);
  }
  /** Before a list is drawn: may this object be changed, and are the pending changes for this list? */
  async function prepare(key, describe) {
    const mine = ++prepSeq;
    closeEditor();
    fields = describe.fields || []; byName = new Map(fields.map((f) => [f.name, f]));
    leftOut.clear();
    if (listKey !== key) { pending.clear(); refused.clear(); after = null; mounted?.destroy(); mounted = null; listKey = key; picklists.clear(); reviewOpen = false; rev++; }
    objectCheck = { ok: false };
    if (!allowed) return;
    const check = canChangeObject(getState().object, describe);
    if (mine === prepSeq) objectCheck = check;
  }
  function touch() {
    rev++;
    if (reviewOpen && !saving) { reviewOpen = false; mounted?.destroy(); mounted = null; status = [ALTERED_NOTE]; showStatus(); }
  }

  // ---------- the cells ----------
  /** Fills one cell of the table (`td`) for this row and column. */
  function cell(td, row, col) {
    const k = cellKey(row.Id, col.key);
    cellUi.set(k, { td, row, col });
    paintCell(k);
  }
  function rowHead(th, row) {
    rowUi.set(row.Id, { th, row });
    paintRow(row.Id);
  }
  /** The sentences under a row: Salesforce's refusals of the whole row, and (while its changes wait) why it was left out of the last review. */
  const rowNotes = (id) => [
    ...(refused.get(id)?.general || []).map((t) => el("div", { class: "frefused", role: "alert", text: t })),
    ...(leftOut.has(id) && pending.get(id)?.size ? [el("div", { class: "frefused", text: leftOut.get(id) })] : []),
  ];
  /** With the list's name column shown, the row header is only for screen readers and the notes sit in the first visible cell. */
  const nameShown = () => showsNameColumn(getState().columns, fields);
  function paintRow(id) {
    const ui = rowUi.get(id);
    if (!ui) return;
    const sr = nameShown(), notes = rowNotes(id);
    ui.th.classList.toggle("sr", sr);
    ui.th.replaceChildren(el("span", { class: "rname", text: rowLabel(ui.row, getState().columns, fields) }), ...(sr ? [] : notes));
    ui.th.closest("tr")?.classList.toggle("has-refusal", !!notes.length);
    const first = getState().columns[0];
    if (sr && first) paintCell(cellKey(id, first.key));
  }
  function paintCell(k) {
    const ui = cellUi.get(k);
    if (!ui || open?.key === k) return;
    const { td, row, col } = ui, s = getState();
    const p = pending.get(row.Id)?.get(col.key), why = refused.get(row.Id)?.byField.get(col.key), mark = after?.result?.get(k);
    const base = cellText(col, row, { locale, timeZone, names: s.names });
    td.classList.toggle("has-pending", !!p);
    td.classList.toggle("was-saved", !p && (mark === "same" || mark === "different"));
    const kids = [];
    const mode = cellMode({ active: active(), col });
    if (mode === "edit") {
      const shown = p ? (p.display === "" ? EMPTY_WORD : p.display) : base.text;
      const btn = el("button", { type: "button", class: `cbtn${!p && base.empty ? " empty" : ""}`, text: shown, "aria-label": `Change ${col.label} of ${labelOfRow(row.Id)}. ${p ? `Will change to ${shown}` : `Now ${base.text}`}`, "data-cell": k });
      btn.disabled = saving;
      btn.addEventListener("click", () => openEditor(k));
      kids.push(btn);
      if (p) {
        const undo = el("button", { type: "button", class: "mini", text: "Undo", "aria-label": `Undo the change to ${col.label} of ${labelOfRow(row.Id)}` });
        undo.disabled = saving;
        undo.addEventListener("click", () => undoCell(row.Id, col.key));
        kids.push(el("div", { class: "cmark" }, el("strong", { text: "Changed" }), el("span", { class: "was", text: ` was: ${base.text}` }), " ", undo));
      }
    } else {
      const span = el("span", { class: `ctext${base.empty ? " empty" : ""}`, text: base.text });
      if (mode === "locked") { span.classList.add("ro"); span.tabIndex = 0; span.dataset.why = `Cannot be changed here: ${col.why}`; span.title = span.dataset.why; span.setAttribute("aria-label", `${base.text}. ${span.dataset.why}`); }
      kids.push(span);
    }
    if (mark === "same" && !p) kids.push(el("div", { class: "cmark ok" }, el("strong", { text: "Saved." })));
    if (mark === "different" && !p) kids.push(el("div", { class: "cmark warnmark" }, el("strong", { text: "Saved, but Salesforce kept a different value." })));
    if (why?.length) kids.push(el("div", { class: "frefused", role: "alert" }, ...why.map((t) => el("div", { text: t }))));
    if (col.key === s.columns[0]?.key && nameShown()) kids.push(...rowNotes(row.Id));
    td.replaceChildren(...kids);
  }
  const paintAll = () => { for (const k of cellUi.keys()) paintCell(k); for (const id of rowUi.keys()) paintRow(id); };
  const undoCell = (rowId, name) => {
    const m = pending.get(rowId); if (!m) return;
    m.delete(name); if (!m.size) pending.delete(rowId);
    refused.get(rowId)?.byField.delete(name);
    touch(); const k = cellKey(rowId, name); paintCell(k); paintRow(rowId); renderPending(); updateWarnings(); say(`The change was undone.`);
    focusIf(cellUi.get(k)?.td.querySelector(".cbtn"));
  };
  function discardAll() {
    if (saving) return;
    const n = pendingCounts(pending).cells;
    pending.clear(); refused.clear(); leftOut.clear(); touch(); closeEditor(); paintAll(); renderPending(); updateWarnings(); say(`All ${n} waiting changes were discarded.`);
    status = []; showStatus();
  }
  const lock = (on) => { saving = on; if (open) { open.node.inert = on; open.node.classList.toggle("locked", on); } paintAll(); renderPending(); if (on) say("A save is running."); }; // renderPending also tells the copy box

  // ---------- reading values for the inputs ----------
  function picklistUi(rt, name) {
    const { api, object } = getState(), key = `${rt}|${name}`;
    if (!picklists.has(key)) picklists.set(key, readPicklistUi(api, object, rt, name));
    return picklists.get(key);
  }
  const controllerValue = (f, row) => (!f.controllerName ? null : pending.get(row.Id)?.has(f.controllerName) ? pending.get(row.Id).get(f.controllerName).value : row[f.controllerName]);
  async function choicesFor(f, row) {
    const ui = await picklistUi(recordTypeFor(row), f.name);
    return { ...picklistChoices(f, { ui, fieldsByName: byName, controllerValue: controllerValue(f, row) }), readable: !!ui };
  }

  // ---------- the editor of one cell ----------
  function closeEditor(focus) {
    if (!open) return;
    const { key, node } = open;
    open = null;
    node.remove();
    paintCell(key);
    if (focus && !focusIf(cellUi.get(key)?.td.querySelector(".cbtn")) && lost()) toStatus();
  }
  async function openEditor(k) {
    if (saving || !active()) return;
    closeEditor();
    const ui = cellUi.get(k);
    if (!ui) return;
    const { td, row, col } = ui, f = col.field, name = col.key, kind = inputKind(f), s = getState(), tok = s.token, api0 = s.api;
    const label = labelOfRow(row.Id), p = pending.get(row.Id)?.get(name);
    const id = `ed-${k.replace(/[^A-Za-z0-9]/g, "")}`;
    const err = el("p", { class: "error", role: "alert", hidden: true });
    const hint = el("p", { class: "hint" });
    const node = el("div", { class: "cedit", role: "group", "aria-label": `Change ${col.label} of ${label}` });
    open = { key: k, node };
    const stale = () => open?.node !== node || getState().token !== tok || !active();
    td.replaceChildren(node);
    let ctx = { timeZone, locale, current: row[name], many: (f.referenceTo || []).length > 1, choices: [] };
    let get, focusEl, badInput = () => false, ready = true, checked = p?.input && kind === "lookup" ? p.input : null;
    const lab = el("label", { for: id, text: `New value of ${col.label}` });
    const start = p ? p.input : initialInput(f, row[name], ctx);
    const addBtn = el("button", { class: "primary", type: "button", text: "Set value" });
    const body = [lab];
    if (kind === "picklist" || kind === "multipicklist") {
      node.append(el("p", { class: "hint", text: "Reading the allowed values…" }));
      const info = await choicesFor(f, row);
      if (stale()) { if (open?.node === node) closeEditor(); return; }
      node.firstChild.remove();
      const held = new Set(String(row[name] ?? "").split(";").filter(Boolean));
      const choices = info.choices;
      ctx = { ...ctx, choices };
      hint.textContent = [info.readable ? "" : DESCRIBE_NOTE, info.needs ? `Choose a value for ${info.needs} first: this field depends on it.` : "", kind === "multipicklist" ? "Tick every value the record should have." : ""].filter(Boolean).join(" ");
      if (kind === "picklist") {
        const sel = el("select", { id });
        const cur = row[name];
        if (!cur || !choices.some((c) => c.value === cur)) sel.append(el("option", { value: cur || "", text: cur ? `${picklistLabels(f, cur)[0]} (current value, not in the list)` : "Choose a value", disabled: !cur }));
        for (const c of choices) sel.append(el("option", { value: c.value, text: c.label === c.value ? c.value : `${c.label} (${c.value})` }));
        sel.value = start || cur || "";
        get = () => sel.value; focusEl = sel; body.push(sel);
      } else {
        const group = el("div", { class: "checks", role: "group", "aria-labelledby": `${id}-l` });
        lab.id = `${id}-l`; lab.removeAttribute("for");
        const boxes = [...new Set([...choices.map((c) => c.value), ...held])].map((v, i) => {
          const c = choices.find((x) => x.value === v), box = el("input", { type: "checkbox", id: `${id}-${i}`, value: v });
          box.checked = start.includes(v);
          group.append(el("label", { class: "check", for: box.id }, box, c ? (c.label === c.value ? c.value : `${c.label} (${c.value})`) : `${picklistLabels(f, v)[0]} (current value, not in the list)`));
          return box;
        });
        get = () => boxes.filter((b) => b.checked).map((b) => b.value); focusEl = boxes[0] || addBtn; body.push(group);
      }
      if (info.needs || !choices.length && !held.size) { ready = false; hint.textContent += choices.length ? "" : " No value fits this record right now."; }
    } else if (kind === "lookup") {
      const input = el("input", { type: "text", id, autocomplete: "off", spellcheck: "false", placeholder: "Paste a record Id or the address of a record page" });
      input.value = checked ? checked.id : "";
      const found = el("p", { class: "hint", role: "status" });
      const check = el("button", { type: "button", text: "Check the record" });
      const showFound = () => { found.textContent = checked ? `Found: ${checked.name} (${checked.objectLabel}), ${checked.id}` : ""; addBtn.disabled = !checked; };
      let seq = 0;
      const run = async () => {
        const mine = ++seq;
        err.hidden = true; checked = null; showFound(); found.textContent = "Checking…";
        let res = null, gone = false;
        try { res = await readLookup(api0, f, input.value); } catch { gone = true; }
        if (mine !== seq || stale()) return;
        if (gone) { err.textContent = "Salesforce could not be reached. Reload the Salesforce tab if you have been away a while, then try again."; err.hidden = false; found.textContent = ""; }
        else if (res.ok) checked = res;
        else { err.textContent = res.why; err.hidden = false; found.textContent = ""; }
        showFound();
        if (checked) focusIf(addBtn);
      };
      check.addEventListener("click", run);
      input.addEventListener("input", () => { seq++; checked = null; err.hidden = true; showFound(); });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); if (checked) addBtn.click(); else run(); } });
      hint.textContent = `Points to: ${(f.referenceTo || []).join(" or ")}. The record is read first and its name shown before you can use it.`;
      get = () => checked; focusEl = input; body.push(el("div", { class: "inputrow" }, input, check), found);
    } else if (kind === "boolean") {
      const sel = el("select", { id }, el("option", { value: "true", text: "Yes" }), el("option", { value: "false", text: "No" }));
      sel.value = start; get = () => sel.value; focusEl = sel; body.push(sel);
    } else if (kind === "longtext") {
      const ta = el("textarea", { id, rows: "4" });
      ta.value = start;
      const count = el("span", { class: "hint" });
      const upd = () => { const c = longTextCount(f, ta.value, row[name]); count.textContent = c.text; count.classList.toggle("over", c.over); };
      ta.addEventListener("input", upd); upd(); get = () => ta.value; focusEl = ta; body.push(ta, count);
    } else {
      const types = { datetime: "datetime-local", date: "date", time: "time", email: "email", phone: "tel", url: "url" };
      const input = el("input", { id, type: types[kind] || "text", autocomplete: "off", spellcheck: "false", inputmode: kind === "number" ? "decimal" : null, step: kind === "datetime" || kind === "time" ? "1" : null, min: kind === "date" ? "1700-01-01" : null, max: kind === "date" ? "4000-12-31" : null });
      input.value = start;
      get = () => input.value; focusEl = input; body.push(input);
      badInput = () => input.validity.badInput;
      if (kind === "number") hint.textContent = numberHint(f);
      else if (f.length > 0 && kind === "text") { const upd = () => { hint.textContent = `${input.value.trim().length.toLocaleString("en-US")} of ${f.length.toLocaleString("en-US")} characters`; hint.classList.toggle("over", input.value.trim().length > f.length); }; input.addEventListener("input", upd); upd(); }
      else if (kind === "time") hint.textContent = "A time of day, kept as typed (it has no time zone).";
      else if (kind === "datetime") {
        const upd = () => { const w = wallToInstant(input.value, timeZone); hint.textContent = `Time zone: ${w.ms !== undefined ? zoneLabel(w.ms, timeZone) : timeZone}. Salesforce stores the exact moment.${w.twice ? " This time happens twice that day (the clocks go back); the first one is used." : ""}${w.gap ? " That time does not exist on that day: the clocks skip it." : ""}`; };
        input.addEventListener("input", upd); upd();
      }
    }
    const emptyBtn = f.nillable === false || kind === "boolean" ? null : el("button", { type: "button", text: "Make empty" });
    const cancel = el("button", { type: "button", text: "Cancel" });
    node.append(...body, hint, err, el("div", { class: "actions" }, addBtn, emptyBtn, cancel));
    if (kind === "lookup") addBtn.disabled = !checked;
    addBtn.disabled = addBtn.disabled || !ready;
    const setPending = (entry) => { const m = pending.get(row.Id) || new Map(); m.set(name, entry); pending.set(row.Id, m); };
    const dropPending = () => { const m = pending.get(row.Id); if (m) { m.delete(name); if (!m.size) pending.delete(row.Id); } refused.get(row.Id)?.byField.delete(name); };
    const done = (msg) => { closeEditor(true); renderPending(); say(msg); updateWarnings(); };
    const put = (res, input) => {
      if (!res.ok) { err.textContent = res.why; err.hidden = false; focusIf(focusEl); return; }
      if (sameValue(f.type, row[name], Array.isArray(res.value) ? res.value.join(";") : res.value)) {
        if (p) { dropPending(); touch(); return done(`${col.label} of ${label} already has that value, so the waiting change was removed.`); }
        err.textContent = `${col.label} already has that value.`; err.hidden = false; focusIf(focusEl); return;
      }
      setPending({ name, label: col.label, type: f.type, value: res.value, display: res.display, stored: res.stored, note: res.note, input });
      touch();
      done(`${col.label} of ${label} will change to ${clipPair("", res.display)[1]}.${res.note ? ` ${res.note}` : ""}`);
    };
    addBtn.addEventListener("click", () => {
      if (badInput()) { err.textContent = `${col.label} needs a real ${kind === "time" ? "time" : kind === "datetime" ? "date and time" : "date"}.`; err.hidden = false; focusIf(focusEl); return; }
      const raw = get();
      put(readInput(f, raw, ctx), raw);
    });
    emptyBtn?.addEventListener("click", () => {
      if (row[name] === null || row[name] === undefined || row[name] === "") { if (p) { dropPending(); touch(); return done(`${col.label} is already empty, so the waiting change was removed.`); } err.textContent = `${col.label} is already empty.`; err.hidden = false; return; }
      setPending({ name, label: col.label, type: f.type, value: null, display: "", stored: "", input: kind === "multipicklist" ? [] : kind === "lookup" ? null : "" });
      touch();
      done(`${col.label} of ${label} will be made empty.`);
    });
    cancel.addEventListener("click", () => closeEditor(true));
    node.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); closeEditor(true); } else if (e.key === "Enter" && kind !== "longtext" && kind !== "lookup" && (e.target.tagName === "SELECT" || e.target.tagName === "INPUT" && e.target.type !== "checkbox")) { e.preventDefault(); addBtn.click(); } });
    if (!focusIf(focusEl)) focusIf(cancel);
    else if (focusEl.tagName === "TEXTAREA" || focusEl.tagName === "INPUT" && ["text", "email", "tel", "url"].includes(focusEl.type)) focusEl.select(); // typing replaces the old value
    node.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  // ---------- the list of pending changes ----------
  function renderPending() {
    const counts = pendingCounts(pending), on = active() && counts.cells > 0;
    $("#pendingBox").hidden = !on;
    $("#pendingHead").textContent = pendingHeading(counts);
    $("#review").hidden = !active();
    $("#review").disabled = saving || reviewing || !on;
    $("#discardAll").disabled = saving;
    const items = [];
    for (const [rowId, m] of pending) for (const p of m.values()) {
      const col = colOf(p.name), old = col && getState().byId.get(rowId) ? cellText(col, getState().byId.get(rowId), { locale, timeZone, names: getState().names }).text : "";
      const [co, cn] = clipPair(old, p.display === "" ? EMPTY_WORD : p.display);
      const undo = el("button", { class: "mini", type: "button", text: "Undo", "aria-label": `Undo the change to ${p.label} of ${labelOfRow(rowId)}`, disabled: saving });
      undo.addEventListener("click", () => undoCell(rowId, p.name));
      items.push(el("li", { "data-cell": cellKey(rowId, p.name) }, el("span", { text: `${labelOfRow(rowId)} · ${p.label}: ${co} → ${cn}${p.stored ? ` (${p.stored})` : ""}${p.note ? ` ${p.note}` : ""}` }), undo));
    }
    $("#pendingList").replaceChildren(...items);
    onPending();
  }
  /** Waiting changes made by "Copy from the parent": [{rowId, name, entry}] or [{rowId, name, drop: true}]. Nothing is sent: they are
   *  ordinary waiting changes, with their Undo, Discard all and Review. False (and nothing done) while a save or a review is running. */
  function applyCopy(changes, sentences) {
    if (saving || reviewing || !active()) return false;
    closeEditor();
    for (const c of changes) {
      const m = pending.get(c.rowId) || new Map();
      if (c.drop) m.delete(c.name); else m.set(c.name, c.entry);
      if (m.size) pending.set(c.rowId, m); else pending.delete(c.rowId);
      refused.get(c.rowId)?.byField.delete(c.name);
    }
    const unused = reviewOpen;
    touch();
    status = [...(unused ? [ALTERED_NOTE] : []), ...sentences];
    say(sentences[0]);
    return true;
  }
  const pendingOf = (rowId, name) => pending.get(rowId)?.get(name);
  const busy = () => saving || reviewing;
  async function updateWarnings() {
    const token = ++warnToken, s = getState();
    const lines = [];
    for (const [rowId, m] of pending) {
      const row = s.byId.get(rowId);
      if (!row) continue;
      const deps = fields.filter((d) => d.controllerName && m.has(d.controllerName));
      if (!deps.length) continue;
      const uis = new Map(await Promise.all(deps.map(async (d) => [d.name, await picklistUi(recordTypeFor(row), d.name)])));
      if (token !== warnToken || getState().token !== s.token || !active()) return;
      for (const t of dependentWarnings({ pending: m, fields, record: row, choicesFor: (d, c) => picklistChoices(d, { ui: uis.get(d.name), fieldsByName: byName, controllerValue: c }).choices })) lines.push(`${labelOfRow(rowId)}: ${t}`);
    }
    if (token !== warnToken) return;
    $("#pendingWarn").replaceChildren(...lines.map((t) => el("li", { text: t })));
  }

  // ---------- review and save ----------
  const showStatus = () => {
    const box = $("#editStatus");
    box.hidden = !status.length;
    box.replaceChildren(...status.map((t) => el("p", { text: t })));
  };
  async function review() {
    const s = getState();
    if (reviewing || saving || !pendingCounts(pending).cells || !active()) return;
    reviewing = true;
    try { await reviewNow(s); } finally { reviewing = false; renderPending(); }
  }
  async function reviewNow(s) {
    const my = rev, tok = s.token, all = new Map([...pending].filter(([, m]) => m.size).map(([id, m]) => [id, new Map(m)]));
    const stale = () => getState().token !== tok || !active();
    const dropped = () => { if (!active() || !pendingCounts(pending).cells) return; status = [REREAD_NOTE]; showStatus(); if (lost()) toStatus(); };
    const altered = () => { reviewOpen = false; status = [ALTERED_NOTE]; showStatus(); if (lost()) toStatus(); };
    closeEditor();
    refused.clear(); leftOut.clear(); status = []; showStatus(); reviewOpen = false;
    paintAll();
    $("#review").disabled = true;
    // First read the edited rows once: a row that changed in Salesforce since this page read it (or is gone) is left out of the plan and says so on the row.
    let verdict;
    try {
      const fresh = await readEditedRows(s.api, s.object, [...all.keys()], recheckNames(s.columns, s.parentField));
      if (stale()) { dropped(); return; }
      if (my !== rev) { altered(); return; }
      verdict = judgeEdited({ ids: [...all.keys()], rows: s.byId, fresh, columns: s.columns, parentField: s.parentField, parentId: s.parent?.id, names: s.names, locale, timeZone });
    } catch (e) {
      if (stale()) { dropped(); return; }
      if (my !== rev) { altered(); return; }
      status = [e?.plain || `${errorWords(e).message} Nothing was reviewed.`]; showStatus(); if (lost()) toStatus(); return;
    }
    for (const l of verdict.left) {
      leftOut.set(l.id, l.text);
      const row = s.byId.get(l.id);
      if (row && l.update) Object.assign(row, l.update); // the values and the stamp Salesforce has now; the person's waiting changes stay
    }
    const snapshot = new Map(verdict.include.map((id) => [id, all.get(id)])); // the plan, and later the save, are judged by this
    const leftLine = verdict.left.length ? leftOutSentence(verdict.left.length, all.size) : "";
    if (!snapshot.size) {
      status = [leftLine, "Nothing was reviewed: every edited row was left out. Press Review and save again to include the rows that changed, once you have looked at them."]; showStatus(); paintAll(); renderPending();
      if (lost()) toStatus();
      return;
    }
    let plan;
    try { plan = await planUpdate(s.api, { object: s.object, changes: planChanges(snapshot) }); }
    catch (e) {
      if (stale()) { dropped(); return; }
      if (my !== rev) { altered(); return; }
      status = [e instanceof WriteError ? e.plain : `The preview could not be made: ${e?.message || e}. If you have been away a while, reload the Salesforce tab and try again.`]; showStatus(); if (lost()) toStatus(); return;
    }
    if (stale()) { dropped(); return; }
    if (my !== rev) { altered(); return; }
    const warn = changedSinceAll(plan, s.byId, (n) => colOf(n)?.label);
    const bad = plan.rows.filter((r) => r.status === "blocked" || r.status === "unchanged");
    for (const r of bad) if (r.status === "blocked") refused.set(r.id, { general: [r.reason], byField: new Map() });
    status = [leftLine, warn.text, plan.counts.toSave ? "" : "Nothing can be saved: " + (bad.map((r) => `${r.name}: ${r.reason}`).join(" ") || "there is nothing to change."), bad.length && plan.counts.toSave ? `${bad.length} of ${plan.rows.length} rows cannot be saved and are left out: ${bad.map((r) => `${r.name} (${r.reason})`).join("; ")}` : ""].filter(Boolean);
    showStatus(); paintAll();
    mounted?.destroy(); mounted = null;
    const sent = sentFromPlan(snapshot, plan);
    const shown = new Map(); // "field|new value" -> what a person recognises (a picklist's label, a lookup's name)
    for (const m of snapshot.values()) for (const p of m.values()) shown.set(`${p.name}|${textOf(p.value)}`, p.display);
    const rowOf = new Map(plan.rows.flatMap((r) => r.fields.map((f) => [f, s.byId.get(r.id)])));
    const describeValue = (x, side) => { if (side === "new") return shown.get(`${x.field}|${x.newText}`); const t = cellValue(x, rowOf.get(x)); return t && !t.empty ? t.text : undefined; };
    const panel = await mountChangePanel($("#changePanel"), plan, { describeValue, fieldLabel: (n) => colOf(n)?.label, onPress: () => lock(true), onAbort: aborted, onDone: (result) => { reviewOpen = false; finished(s, snapshot, sent, result).catch((e) => failedAfter(e)); } });
    if (stale() || my !== rev) { panel.destroy(); if (stale()) dropped(); else altered(); return; }
    mounted = panel; reviewOpen = true;
  }
  async function aborted() {
    lock(false);
    if (allowed) return;
    pending.clear(); refused.clear(); mounted?.destroy(); mounted = null; reviewOpen = false; rev++;
    status = [NOT_SENT_OFF_NOTE]; showStatus();
    await rerender(); showStatus();
    if (lost()) toStatus();
  }
  function failedAfter(e) {
    lock(false);
    status = [`The save ended, but this page had a problem afterwards (${e?.message || e}). The result is in the panel. Press Refresh to read the list again and check it.`];
    showStatus();
  }
  async function finished(s, snapshot, sent, result) {
    lock(false);
    const off = !allowed;
    const saved = result.rows.filter((r) => r.status === "saved"), notSaved = result.rows.filter((r) => !["saved", "skipped"].includes(r.status));
    // what was saved leaves the waiting list; only what the plan held
    const marks = { sent: new Map(), before: new Map() };
    for (const r of saved) {
      const names = sent.get(r.id) || [], m = pending.get(r.id), list = [];
      for (const n of names) { const p = m?.get(n); if (p && snapshot.get(r.id)?.get(n) === p) { list.push({ name: n, type: p.type, value: p.value }); m.delete(n); } }
      if (m && !m.size) pending.delete(r.id);
      marks.sent.set(r.id, list); marks.before.set(r.id, s.byId.get(r.id));
    }
    refused.clear();
    const lines = [];
    for (const r of notSaved) {
      const w = refusalWords(r), name = r.name || labelOfRow(r.id);
      const byField = new Map([...w.byField].filter(([n]) => cellUi.has(cellKey(r.id, n))));
      refused.set(r.id, { general: w.general, byField });
      const loose = [...w.byField].filter(([n]) => !cellUi.has(cellKey(r.id, n))).flatMap(([n, t]) => t.map((x) => `${x} (field ${n})`));
      lines.push(`${name}: ${r.status === "changed" || r.status === "unknown" ? r.reason : "Not saved."} ${[...w.general, ...loose].join(" ")}`.trim());
    }
    const head = `Saved ${saved.length} of ${result.rows.length} row${result.rows.length === 1 ? "" : "s"}.${notSaved.length ? ` ${notSaved.length} not saved: the changes for ${notSaved.length === 1 ? "it are" : "them are"} kept below. Correct and review again.` : ""}`;
    if (off) for (const r of notSaved) pending.delete(r.id);
    if (off && notSaved.length) refused.clear();
    status = [head, ...lines, ...(off ? [OFF_AFTER_SAVE_NOTE] : [])];
    lastSave = head;
    paintAll(); renderPending(); showStatus();
    if (saved.length) {
      after = { id: listKey, ...marks };
      if (!(await reload())) { after = null; status = [SAVED_NOT_READ_NOTE, ...status]; lastSave = SAVED_NOT_READ_NOTE; showStatus(); toStatus(); }
      return;
    }
    if (notSaved.some((r) => r.status === "changed" || r.status === "unknown")) {
      const ok = await reload();
      status = [...status, ok ? "The list was read again." : "The list could not be read again, so the values shown may be out of date."];
      showStatus();
    }
  }

  /** After the list was drawn again: marks on the cells that were saved, the status, the pending list. */
  function afterRender() {
    const s = getState();
    $("#footer").textContent = allowed ? FOOTER_ON : footerOff;
    const note = $("#editNote");
    note.hidden = !allowed;
    note.textContent = !allowed ? "" : objectCheck.ok ? HELP : `${objectCheck.why} Nothing on this page can be changed.`;
    if (after && after.id === listKey && !after.result) {
      const res = new Map(), diff = [];
      for (const [rowId, list] of after.sent) {
        const now = s.byId.get(rowId);
        for (const x of list) {
          const same = !!now && sameValue(x.type, now[x.name], Array.isArray(x.value) ? x.value.join(";") : x.value);
          res.set(cellKey(rowId, x.name), same ? "same" : "different");
          if (!same) diff.push(`${labelOfRow(rowId)} · ${colOf(x.name)?.label || x.name}: you sent ${textOf(x.value) || "(empty)"}, Salesforce now has ${now ? cellText(colOf(x.name) || { key: x.name }, now, { locale, timeZone, names: s.names }).text : "(not found)"}. Your org's automation probably changed it.`);
        }
      }
      after.result = res;
      const total = [...after.sent.values()].reduce((n, l) => n + l.length, 0);
      status = [`Saved ${total} change${total === 1 ? "" : "s"} in ${after.sent.size} row${after.sent.size === 1 ? "" : "s"}. The list was read again and shows what Salesforce has now.`, ...status.slice(1).filter((t) => t !== SAVED_READING_NOTE), ...diff];
      lastSave = status[0];
      showStatus(); toStatus();
    }
    showStatus();
    paintAll(); renderPending(); updateWarnings();
  }

  // ---------- leaving ----------
  /** Runs `go` unless the person has unsaved changes and does not want to lose them. Resolves to what `go` gave, or false. */
  function guard(go) {
    const box = $("#guardBox");
    if (!box.hidden) return Promise.resolve(false);
    const n = pendingCounts(pending).cells;
    if (!saving && !n) { after = null; return Promise.resolve(go()); }
    return new Promise((resolve) => {
      const keep = el("button", { type: "button", class: "primary", text: saving ? "OK" : "Keep my changes" });
      const drop = el("button", { type: "button", text: "Discard them and go on" });
      const asked = document.activeElement;
      const finish = (v) => { box.hidden = true; box.replaceChildren(); resolve(v); };
      keep.addEventListener("click", () => { finish(false); if (!focusIf(asked) && !focusIf($("#pendingHead"))) focusIf($("#recordInput")); });
      drop.addEventListener("click", () => { pending.clear(); refused.clear(); leftOut.clear(); status = []; after = null; mounted?.destroy(); mounted = null; reviewOpen = false; rev++; box.hidden = true; box.replaceChildren(); resolve(go()); if (!focusIf(asked)) focusIf($("#recordInput")); });
      box.replaceChildren(el("p", { id: "guardText", text: saving ? "A save is running. Wait until it has finished." : `You have ${n} change${n === 1 ? "" : "s"} that ${n === 1 ? "is" : "are"} not saved. If you go on, ${n === 1 ? "it is" : "they are"} lost.` }), el("div", { class: "actions" }, keep, saving ? null : drop));
      box.hidden = false;
      focusIf(keep);
    });
  }

  /** Whether any waiting change is in this column (a column that has some is not removed). */
  const pendingInColumn = (name) => [...pending.values()].some((m) => m.has(name));
  /** Says a sentence in the status box and moves focus to it. */
  const tell = (text) => { status = [text]; showStatus(); toStatus(); };
  return { applyCopy, pendingOf, busy, pendingInColumn, tell, toStatus, init, prepare, resetCells: () => { cellUi.clear(); rowUi.clear(); }, cell, rowHead, afterRender, guard, isActive: active, pendingCount: () => pendingCounts(pending).cells, closeEditor };
}

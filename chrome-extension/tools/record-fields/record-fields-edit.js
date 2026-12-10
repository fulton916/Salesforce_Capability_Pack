// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "All fields of this record", changing a value. The only file of this tool that sends anything (through planUpdate and the shared panel,
// both in shared/): everything else here is the page. Works only while "Allow changes to Salesforce" is on and the object may be changed
// (canChangeObject); with the switch off nothing here draws anything. The rules are in record-fields-edit-logic.js, the reads in -edit-read.js.
// Org text goes onto the page with textContent only. Nothing is stored: pending changes live in this page until saved, undone or closed.
import { readAllowChanges, watchAllowChanges } from "../../shared/menu-settings.js";
import { canChangeObject, planUpdate, sameValue, WriteError } from "../../shared/org-write.js";
import { mountChangePanel, clipPair } from "../../shared/change-panel.js";
import { formatValue, EMPTY_WORD } from "./record-fields-logic.js";
import {
  whyNotEditable, compoundParents, inputKind, readInput, initialInput, numberHint, picklistChoices, recordTypeFor, dependentWarnings, pendingLine, changedSinceRead, changedSinceText,
  afterSave, refusalWords, wallToInstant, zoneLabel, browserZone, DESCRIBE_NOTE, SWITCHED_OFF_NOTE, SWITCHED_OFF_SAVING_NOTE, NOT_SENT_OFF_NOTE, OFF_AFTER_SAVE_NOTE, SAVED_READING_NOTE, REREAD_NOTE, OFF_NOTES, ALTERED_NOTE, SAVED_NOT_READ_NOTE, statusAfterSwitchOff, sentFromPlan, timeText, labelsWithNames,
} from "./record-fields-edit-logic.js";
import { readPicklistUi, readLookup } from "./record-fields-edit-read.js";

export const HELP = "To change a value, press Change on its row, then add it to your changes. Nothing is sent until you review the changes and confirm.";
const FOOTER_ON = "Changing values is turned on in Settings. This page only changes a value after you review it and confirm; nothing about the record is kept here.";

/** `deps`: { el, $, getState() -> {api, facts, rows}, rerender(), reload(id) -> promise (reads the record again without asking), locale, timeZone }. */
export function createEditor({ el, $, getState, rerender, reload, locale, timeZone = browserZone() }) {
  let allowed = false, objectCheck = { ok: false }, fields = [], byName = new Map(), parents = new Set();
  const pending = new Map(); // field API name -> {name, label, type, value, display, stored, input}
  let pendingId = "", refused = new Map(), general = [], saving = false, mounted = null, open = null, after = null, status = [], warnToken = 0;
  let lostEditor = "", dropNote = false; // lostEditor: a sentence about an editor that a new read closed; dropNote: a preview was dropped by a read of the same record
  let rev = 0, reviewing = false, reviewOpen = false, switchSeq = 0, prepSeq = 0; // rev: counts alterations of the pending list; reviewOpen: a panel that has not been used yet
  const rowUi = new Map(); // field API name -> {r, btn, pend, refuse}
  const picklists = new Map();
  const say = (t) => { $("#editLive").textContent = ""; setTimeout(() => { $("#editLive").textContent = t; }, 30); };
  const active = () => allowed && objectCheck.ok;
  let lastSave = "", focusBack = ""; // lastSave: the first sentence of the last save's result; focusBack: the field whose editor a new read closed while the person was typing in it
  // Focus: only a target that can be used right now (in the page, shown, not disabled, not inert) gets it; `lost` is true when nothing usable has the focus (the body, or something gone, hidden or disabled).
  const usable = (n) => !!n && n.isConnected && !n.disabled && !n.inert && !n.closest("[inert]") && n.checkVisibility?.() !== false;
  const focusIf = (n) => { if (!usable(n)) return false; n.focus(); return document.activeElement === n; };
  const lost = () => { const a = document.activeElement; return !a || a === document.body || !usable(a); };
  const toStatus = () => focusIf($("#editStatus"));

  // ---------- the switch and the object ----------
  async function readSwitch() { const t = ++switchSeq, v = await readAllowChanges(); if (t === switchSeq) allowed = v; } // an older answer never replaces a newer one
  let footerOff = "";
  async function init() {
    footerOff = $("#footer").textContent;
    await readSwitch();
    watchAllowChanges(async () => {
      const was = allowed;
      await readSwitch();
      const hadUi = !!(open || pending.size || mounted || saving || reviewing); // something of ours was in use: only then may the focus be brought to the status
      if (was && !allowed) {
        const unused = reviewOpen; // a panel nobody has used yet (it would only say "turned off"); a panel with a result stays
        closeEditor(); rev++; reviewOpen = false;
        if (saving) status = [SWITCHED_OFF_SAVING_NOTE]; // a save under way may still finish: the panel stays, and its true result is shown when it ends (finished)
        else { pending.clear(); refused.clear(); general = []; if (unused) { mounted?.destroy(); mounted = null; } status = after && !after.result ? [SAVED_READING_NOTE, OFF_AFTER_SAVE_NOTE] : statusAfterSwitchOff(status, lastSave); if (status.length > 1) lastSave = status[0]; }
      }
      if (!was && allowed) status = status.filter((t) => !OFF_NOTES.includes(t)); // no stale "turned off" sentence, and no panel that says so, once the switch is on again
      if (was !== allowed) { await rerender(); if (!allowed && hadUi) { showStatus(); if (lost()) toStatus(); } } // after the last redraw, and not from something the person is using
    });
    addEventListener("beforeunload", (e) => { if (pending.size) { e.preventDefault(); e.returnValue = ""; } });
    $("#review").addEventListener("click", review);
  }
  /** Before a record is drawn: may this object be changed, and are the pending changes for this record? */
  async function prepare(facts) {
    const mine = ++prepSeq;
    if (open && open.node.contains(document.activeElement)) focusBack = open.name;
    if (open?.held) lostEditor = `The editor of ${rowUi.get(open.name)?.r.label || open.name} was closed when the record was read again, and what you typed in it was not added. Press Change to start again.`;
    closeEditor(); // an editor of the record before is gone with its rows
    fields = facts.fields; byName = new Map(fields.map((f) => [f.name, f])); parents = compoundParents(fields);
    if (pendingId !== facts.id) { pending.clear(); refused.clear(); general = []; after = after?.id === facts.id ? after : null; mounted?.destroy(); mounted = null; pendingId = facts.id; picklists.clear(); reviewOpen = false; dropNote = false; rev++; }
    objectCheck = { ok: false };
    if (!allowed) return;
    let check;
    try { check = canChangeObject(facts.object.name, await getState().api.describe(facts.object.name)); } catch { check = { ok: false, why: "This object could not be judged, so it cannot be changed with this tool." }; }
    if (mine === prepSeq) objectCheck = check; // an answer for an older record is dropped
  }

  /** Called on every alteration of the pending list (add, change again, undo, make empty): a review that is open, or being made, no longer matches it. */
  function touch() {
    rev++;
    if (reviewOpen && !saving) { reviewOpen = false; mounted?.destroy(); mounted = null; status = [ALTERED_NOTE]; showStatus(); }
  }

  // ---------- the rows ----------
  function decorate(r, li, valueBox) {
    if (!active()) return;
    const why = whyNotEditable(r.field, { isParent: parents.has(r.name), returned: r.state !== "notReturned" });
    if (why) { valueBox.append(el("div", { class: "fnochange", text: `Cannot be changed here: ${why}` })); return; }
    const btn = el("button", { class: "mini", type: "button", text: "Change", "aria-label": `Change ${r.label}` });
    btn.addEventListener("click", () => openEditor(r.name));
    li.querySelector(".fcopy").append(btn);
    const ui = { r, li, btn, pend: el("div", { class: "fpending", hidden: true }), refuse: el("div", { class: "frefused", role: "alert", hidden: true }) };
    valueBox.append(ui.pend, ui.refuse);
    rowUi.set(r.name, ui);
    paintRow(r.name);
  }
  /** [old, new] as the review shows them: cut near the first difference when long ("…"), the same line breaks on both sides. Only for display. */
  const shortPair = (name, display) => { const old = rowUi.get(name)?.r; return clipPair(old ? (old.state === "empty" ? EMPTY_WORD : old.shown) : "", display); };
  function paintRow(name) {
    const ui = rowUi.get(name);
    if (!ui) return;
    const p = pending.get(name), why = refused.get(name), mark = after?.result?.typed.get(name), auto = after?.result?.automation.includes(name);
    ui.btn.textContent = p ? "Change again" : "Change";
    ui.btn.disabled = saving;
    ui.li.classList.toggle("has-pending", !!p);
    ui.li.classList.toggle("was-saved", !p && !!(mark || auto));
    const strong = (t) => el("strong", { text: t });
    const line = p ? [strong("Will change to: "), p.display === "" ? EMPTY_WORD : shortPair(name, p.display)[1], p.stored ? el("span", { class: "fstored-inline", text: ` (${p.stored})` }) : null, p.note ? el("span", { class: "fstored-inline", text: ` ${p.note}` }) : null]
      : mark === "same" ? [strong("Saved. "), "Salesforce now has this value."]
      : mark === "different" ? [strong("Saved, but Salesforce kept a different value. "), "The value above is what it has now."]
      : auto ? [strong("Changed by Salesforce or your org's automation "), "when the record was saved."] : null;
    ui.pend.hidden = !line;
    ui.pend.replaceChildren(...(line || []).filter(Boolean));
    ui.refuse.hidden = !why;
    ui.refuse.replaceChildren(...(why || []).map((t) => el("div", { text: t })));
  }
  const lock = (on) => { saving = on; if (open) { open.node.inert = on; open.node.classList.toggle("locked", on); open.held = open.held || on; if (on) say("A save is running. The editor that is open is locked until it ends; what you typed stays in it."); } for (const n of rowUi.keys()) paintRow(n); renderPending(); }; // an editor open during a save stays, with what was typed, and cannot be used until it ends

  // ---------- reading values for the inputs ----------
  function picklistUi(name) {
    const { api, facts } = getState(), rt = recordTypeFor(facts.record), key = `${rt}|${name}`;
    if (!picklists.has(key)) picklists.set(key, readPicklistUi(api, facts.object.name, rt, name));
    return picklists.get(key);
  }
  const controllerValue = (f) => (!f.controllerName ? null : pending.has(f.controllerName) ? pending.get(f.controllerName).value : getState().facts.record[f.controllerName]);
  async function choicesFor(f) {
    const ui = await picklistUi(f.name);
    return { ...picklistChoices(f, { ui, fieldsByName: byName, controllerValue: controllerValue(f) }), readable: !!ui };
  }

  // ---------- the editor of one field ----------
  function closeEditor(focus) {
    if (!open) return;
    open.node.remove();
    const n = open.name;
    open = null;
    if (focus && !focusIf(rowUi.get(n)?.btn) && lost()) toStatus();
  }
  async function openEditor(name) {
    if (saving || !active()) return;
    closeEditor();
    const ui = rowUi.get(name), { r } = ui, f = r.field, kind = inputKind(f), { facts } = getState(), record = facts.record;
    const id = `ed-${name}`, p = pending.get(name), api0 = getState().api;
    const err = el("p", { class: "error", role: "alert", hidden: true });
    const hint = el("p", { class: "hint" });
    const node = el("div", { class: "fedit", role: "group", "aria-label": `Change ${r.label}` });
    open = { name, node };
    const stale = () => open?.node !== node || getState().facts !== facts || !active(); // closed, replaced, another record, or the switch went off
    ui.li.append(node);
    let ctx = { timeZone, locale, current: record[name], many: (f.referenceTo || []).length > 1, choices: [] };
    let get, focusEl, badInput = () => false, ready = true, checked = p?.input && kind === "lookup" ? p.input : null;
    const label = el("label", { for: id, text: `New value of ${r.label}` });
    const start = p ? p.input : initialInput(f, record[name], ctx);
    const addBtn = el("button", { class: "primary", type: "button", text: "Add to changes" });
    const body = [label];
    if (kind === "picklist" || kind === "multipicklist") {
      node.append(el("p", { class: "hint", text: "Reading the allowed values…" }));
      const info = await choicesFor(f);
      if (stale()) { if (open?.node === node) closeEditor(); return; } // closed or replaced meanwhile, or the record or the switch changed
      node.firstChild.remove();
      const held = new Set(String(record[name] ?? "").split(";").filter(Boolean));
      const choices = info.choices;
      ctx = { ...ctx, choices };
      hint.textContent = [info.readable ? "" : DESCRIBE_NOTE, info.needs ? `Choose a value for ${info.needs} first: this field depends on it.` : "", kind === "multipicklist" ? "Tick every value the record should have." : ""].filter(Boolean).join(" ");
      if (kind === "picklist") {
        const sel = el("select", { id });
        if (!record[name] || !choices.some((c) => c.value === record[name])) sel.append(el("option", { value: record[name] || "", text: record[name] ? `${r.shown} (current value, not in the list)` : "Choose a value", disabled: !record[name] }));
        for (const c of choices) sel.append(el("option", { value: c.value, text: c.label === c.value ? c.value : `${c.label} (${c.value})` }));
        sel.value = start || record[name] || "";
        get = () => sel.value; focusEl = sel; body.push(sel);
      } else {
        const group = el("div", { class: "checks", role: "group", "aria-labelledby": `${id}-l` });
        label.id = `${id}-l`; label.removeAttribute("for");
        const boxes = [...new Set([...choices.map((c) => c.value), ...held])].map((v, i) => {
          const c = choices.find((x) => x.value === v), box = el("input", { type: "checkbox", id: `${id}-${i}`, value: v });
          box.checked = start.includes(v);
          group.append(el("label", { class: "check", for: box.id }, box, c ? (c.label === c.value ? c.value : `${c.label} (${c.value})`) : `${picklistLabelOf(f, v)} (current value, not in the list)`));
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
      let seq = 0; // a check whose answer comes after the text was changed, or another check was started, or the editor was left, is dropped
      const run = async () => {
        const mine = ++seq;
        err.hidden = true; checked = null; showFound(); found.textContent = "Checking…";
        let res = null, lost = false;
        try { res = await readLookup(api0, f, input.value); } catch { lost = true; }
        if (mine !== seq || stale()) return;
        if (lost) { err.textContent = "Salesforce could not be reached. Reload the Salesforce tab if you have been away a while, then try again."; err.hidden = false; found.textContent = ""; }
        else if (res.ok) checked = res;
        else { err.textContent = res.why; err.hidden = false; found.textContent = ""; }
        showFound();
        if (checked) focusIf(addBtn); // the checked record is shown: the next step is Add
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
      const ta = el("textarea", { id, rows: "5" });
      ta.value = start;
      const count = el("span", { class: "hint" });
      const upd = () => { count.textContent = [f.length > 0 ? `${ta.value.trim().length.toLocaleString("en-US")} of ${f.length.toLocaleString("en-US")} characters.` : "", ta.value !== ta.value.trim() ? "Spaces or line breaks at the start or end will be removed, as Salesforce does." : ""].filter(Boolean).join(" "); count.classList.toggle("over", f.length > 0 && ta.value.trim().length > f.length); };
      ta.addEventListener("input", upd); upd(); get = () => ta.value; focusEl = ta; body.push(ta, count);
    } else {
      const types = { datetime: "datetime-local", date: "date", time: "time", email: "email", phone: "tel", url: "url" };
      const input = el("input", { id, type: types[kind] || "text", autocomplete: "off", spellcheck: "false", inputmode: kind === "number" ? "decimal" : null, step: kind === "datetime" || kind === "time" ? "1" : null, min: kind === "date" ? "1700-01-01" : null, max: kind === "date" ? "4000-12-31" : null });
      input.value = start;
      get = () => input.value; focusEl = input; body.push(input);
      badInput = () => input.validity.badInput;
      if (kind === "number") hint.textContent = `${numberHint(f)}${f.type === "currency" && typeof record.CurrencyIsoCode === "string" ? ` Currency: ${record.CurrencyIsoCode}.` : ""}`;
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
    const unchanged = () => { // the value Salesforce already has: a waiting change for the field is taken away
      pending.delete(name); refused.delete(name); touch();
      done(`${r.label} already has that value, so the waiting change was removed.`);
    };
    const put = (res, input) => {
      if (!res.ok) { err.textContent = res.why; err.hidden = false; focusIf(focusEl); return; }
      if (sameValue(f.type, record[name], Array.isArray(res.value) ? res.value.join(";") : res.value)) {
        if (pending.has(name)) return unchanged();
        err.textContent = `${r.label} already has that value.`; err.hidden = false; focusIf(focusEl); return;
      }
      pending.set(name, { name, label: r.label, type: f.type, value: res.value, display: res.display, stored: res.stored, note: res.note, input });
      touch();
      done(`${r.label} will change to ${shortPair(name, res.display)[1]}.${res.note ? ` ${res.note}` : ""}`);
    };
    const done = (msg) => { closeEditor(true); paintRow(name); renderPending(); say(msg); updateWarnings(); };
    addBtn.addEventListener("click", () => {
      if (badInput()) { err.textContent = kind === "time" ? `${r.label} needs a real time.` : `${r.label} needs a real ${kind === "datetime" ? "date and time" : "date"}.`; err.hidden = false; focusIf(focusEl); return; } // the browser gives "" for a date such as 30 February
      const raw = get();
      put(readInput(f, raw, ctx), raw);
    });
    emptyBtn?.addEventListener("click", () => {
      if (r.state === "empty") { if (pending.has(name)) return unchanged(); err.textContent = `${r.label} is already empty.`; err.hidden = false; return; }
      pending.set(name, { name, label: r.label, type: f.type, value: null, display: "", stored: "", input: kind === "multipicklist" ? [] : kind === "lookup" ? null : "" });
      touch();
      done(`${r.label} will be made empty.`);
    });
    cancel.addEventListener("click", () => closeEditor(true));
    node.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); closeEditor(true); } else if (e.key === "Enter" && kind !== "longtext" && kind !== "lookup" && e.target.tagName === "INPUT" && e.target.type !== "checkbox") { e.preventDefault(); addBtn.click(); } });
    if (!focusIf(focusEl)) focusIf(cancel);
    node.scrollIntoView({ block: "nearest" });
  }
  const picklistLabelOf = (f, v) => (f.picklistValues || []).find((p) => p.value === v)?.label || v;

  // ---------- the list of pending changes ----------
  function renderPending() {
    const on = active() && pending.size > 0;
    $("#pendingBox").hidden = !on;
    $("#pendingHead").textContent = `${pending.size} change${pending.size === 1 ? "" : "s"} waiting`;
    $("#review").disabled = saving || reviewing || !on;
    $("#pendingList").replaceChildren(...[...pending.values()].map((p) => {
      const undo = el("button", { class: "mini", type: "button", text: "Undo", "aria-label": `Undo the change to ${p.label}`, disabled: saving });
      undo.addEventListener("click", () => {
        const names = [...pending.keys()], i = names.indexOf(p.name);
        pending.delete(p.name); refused.delete(p.name); touch(); paintRow(p.name); renderPending(); updateWarnings(); say(`The change to ${p.label} was undone.`);
        const next = names[i + 1] || names[i - 1];
        if (!focusIf(next && $("#pendingList").querySelector(`[data-field="${next}"] button`)) && !focusIf(rowUi.get(p.name)?.btn) && !focusIf($("#pendingHead"))) toStatus(); // the list is gone with its last change: back to the row
      });
      const [co, cn] = shortPair(p.name, p.display);
      return el("li", { "data-field": p.name }, el("span", { text: pendingLine({ ...p, display: cn }, co) + (p.note ? ` ${p.note}` : "") }), undo);
    }));
  }
  async function updateWarnings() {
    const token = ++warnToken, { facts } = getState();
    if (!facts) return;
    const deps = fields.filter((d) => d.controllerName && pending.has(d.controllerName));
    const uis = new Map(await Promise.all(deps.map(async (d) => [d.name, await picklistUi(d.name)])));
    if (token !== warnToken || getState().facts !== facts || !active()) return;
    const lines = dependentWarnings({ pending, fields, record: facts.record, choicesFor: (d, c) => picklistChoices(d, { ui: uis.get(d.name), fieldsByName: byName, controllerValue: c }).choices });
    $("#pendingWarn").replaceChildren(...lines.map((t) => el("li", { text: t })));
  }

  // ---------- review and save ----------
  const showStatus = () => {
    const box = $("#editStatus");
    box.hidden = !status.length;
    box.replaceChildren(...status.map((t) => el("p", { text: t })));
  };
  function describeValue(x, side, snapshot) {
    const ui = rowUi.get(x.field), { facts } = getState();
    if (!ui || !["picklist", "multipicklist", "reference", "datetime", "time"].includes(ui.r.field.type)) return undefined;
    if (side === "new") return snapshot.find((p) => p.name === x.field)?.display;
    if (ui.r.field.type === "time") return x.old ? timeText(x.old) : undefined;
    const v = formatValue(ui.r.field, x.old, { locale, timeZone, record: facts.record, link: facts.links?.[x.old] });
    return v.empty ? undefined : v.shown;
  }
  async function review() {
    const { facts } = getState();
    if (reviewing || saving || !facts || !pending.size || pendingId !== facts.id || !active()) return;
    reviewing = true;
    try { await reviewNow(facts); } finally { reviewing = false; renderPending(); }
  }
  async function reviewNow(facts) {
    const { api } = getState(), my = rev, snapshot = [...pending.values()]; // the plan, and later the save, are judged by this list
    const stale = () => getState().facts !== facts || !active();
    const dropped = () => { // the record was read again (Refresh) while the preview was made: say so, now or when the page is drawn again
      if (!active() || !pending.size) return;
      const now = getState().facts;
      if (now && now.id === pendingId) { status = [REREAD_NOTE]; showStatus(); if (lost()) toStatus(); } else dropNote = true;
    };
    const altered = () => { reviewOpen = false; status = [ALTERED_NOTE]; showStatus(); if (lost()) toStatus(); };
    closeEditor();
    refused.clear(); general = []; status = []; showStatus(); reviewOpen = false;
    for (const n of rowUi.keys()) paintRow(n);
    $("#review").disabled = true;
    let plan;
    try { plan = await planUpdate(api, { object: facts.object.name, changes: [{ id: facts.id, values: Object.fromEntries(snapshot.map((p) => [p.name, p.value])) }] }); }
    catch (e) {
      if (stale()) { dropped(); return; }
      if (my !== rev) { altered(); return; }
      status = [e instanceof WriteError ? e.plain : `The preview could not be made: ${e?.message || e}. If you have been away a while, reload the Salesforce tab and try again.`]; showStatus(); if (lost()) toStatus(); return;
    }
    if (stale()) { dropped(); return; } // another record was loaded, or the switch went off, while the preview was made
    if (my !== rev) { altered(); return; }
    const row = plan.rows[0], warn = changedSinceText(changedSinceRead(plan, facts.record));
    status = [warn, row.status === "blocked" ? `Nothing can be saved: ${row.reason}` : row.status === "unchanged" ? "Salesforce already has these values, so there is nothing to save." : ""].filter(Boolean);
    showStatus();
    mounted?.destroy(); mounted = null;
    const sent = sentFromPlan(snapshot, plan); // what the plan held, and nothing else
    const panel = await mountChangePanel($("#changePanel"), plan, { describeValue: (x, side) => describeValue(x, side, snapshot), onPress: () => lock(true), onAbort: aborted, onDone: (result) => { reviewOpen = false; finished(facts, sent, result).catch((e) => failedAfter(e)); } });
    if (stale() || my !== rev) { panel.destroy(); if (stale()) dropped(); else altered(); return; } // altered or left while the panel was being drawn
    mounted = panel; reviewOpen = true;
  }
  /** The save did not start after all. With the switch off now, nothing was sent, and nothing is kept waiting. */
  async function aborted() {
    lock(false);
    if (allowed) return;
    pending.clear(); refused.clear(); general = []; mounted?.destroy(); mounted = null; reviewOpen = false; rev++;
    status = [NOT_SENT_OFF_NOTE]; showStatus();
    await rerender(); showStatus();
    if (lost()) toStatus(); // the panel the person pressed Save in is gone
  }
  /** Something went wrong after a save ended: say so in plain words, never hide the result in the panel. */
  function failedAfter(e) {
    lock(false);
    status = [`The save ended, but this page had a problem afterwards (${e?.message || e}). The result is in the panel. Press Refresh to read the record again and check it.`];
    showStatus();
  }
  async function finished(facts, sent, result) {
    lock(false);
    const row = result.rows[0], w = refusalWords(row), off = !allowed; // off: the switch was turned off while the save ran
    if (off && row.status !== "saved") { pending.clear(); refused.clear(); } // no more editing, so nothing is kept waiting
    if (row.status === "saved") {
      after = { id: facts.id, sent: sent.map((p) => ({ name: p.name, type: p.type, value: p.value, label: p.label })), before: facts.record };
      for (const p of sent) if (pending.get(p.name) === p) pending.delete(p.name); // only what the plan held
      pendingId = facts.id;
      for (const n of rowUi.keys()) paintRow(n);
      renderPending();
      if (!(await reload(facts.id))) { status = [SAVED_NOT_READ_NOTE, ...(allowed ? [] : [OFF_AFTER_SAVE_NOTE])]; lastSave = SAVED_NOT_READ_NOTE; showStatus(); toStatus(); } // the change is saved; say so even when the record cannot be read
      return;
    }
    general = w.general; refused = new Map([...w.byField].filter(([n]) => rowUi.has(n)));
    const loose = [...w.byField].filter(([n]) => !rowUi.has(n)).flatMap(([n, t]) => t.map((x) => `${x} (field ${n})`));
    const lead = off ? (row.status === "failed" ? "Not saved." : row.reason) : row.status === "changed" || row.status === "unknown" ? `${row.reason} Your changes are kept below.` : "Not saved. Your changes are kept below: correct them and review again.";
    const tail = off ? [OFF_AFTER_SAVE_NOTE] : [];
    status = [...new Set([lead, ...general, ...loose, ...tail])];
    lastSave = lead;
    showStatus();
    for (const n of rowUi.keys()) paintRow(n);
    renderPending();
    if (row.status === "changed" || row.status === "unknown") {
      const ok = await reload(facts.id);
      status = [`${lead} ${ok ? "The record was read again." : "The record could not be read again, so the values shown may be out of date."}`, ...general, ...loose, ...(allowed ? [] : [OFF_AFTER_SAVE_NOTE])];
      lastSave = status[0];
      showStatus();
    }
  }

  /** After the record was drawn again: the status lines for a save, the marks on the rows, the pending list. */
  function afterRender() {
    const { facts } = getState();
    const note = $("#editNote");
    $("#footer").textContent = allowed ? FOOTER_ON : footerOff;
    note.hidden = !allowed;
    note.textContent = !allowed ? "" : objectCheck.ok ? HELP : `${objectCheck.why} Nothing on this page can be changed.`;
    if (dropNote) { dropNote = false; if (pending.size) { status = [REREAD_NOTE]; showStatus(); } }
    if (after && after.id === facts.id && !after.result) {
      after.result = afterSave(after.sent, after.before, facts.record, fields);
      const diff = after.sent.filter((s) => after.result.typed.get(s.name) === "different").map((s) => `${s.label}: you sent ${Array.isArray(s.value) ? s.value.join(";") : s.value === null ? "(empty)" : s.value}, Salesforce now has ${rowText(s.name)}. Your org's automation probably changed it.`);
      const other = labelsWithNames(after.result.automation, fields);
      status = [`Saved ${after.sent.length} field${after.sent.length === 1 ? "" : "s"}. The record was read again and shows what Salesforce has now.`, ...diff, other.length ? `Also changed by Salesforce or your org's automation: ${other.join(", ")}.` : "", allowed ? "" : OFF_AFTER_SAVE_NOTE].filter(Boolean);
      for (const n of rowUi.keys()) paintRow(n);
      lastSave = status[0];
      showStatus();
      toStatus();
    }
    if (lostEditor) { status = [...status, lostEditor]; lostEditor = ""; }
    showStatus();
    if (focusBack) { const n = focusBack; focusBack = ""; if (!toStatus()) focusIf(rowUi.get(n)?.btn); } // the editor that held the focus was closed by this read
    for (const n of rowUi.keys()) paintRow(n);
    renderPending();
    updateWarnings();
  }
  const rowText = (name) => { const r = getState().rows.find((x) => x.name === name); return r ? (r.state === "empty" ? EMPTY_WORD : r.shown) : ""; };

  // ---------- leaving ----------
  /** Runs `go` unless the person has unsaved changes and does not want to lose them. Resolves to what `go` gave, or false. */
  function guard(go) {
    const box = $("#guardBox");
    if (!box.hidden) return Promise.resolve(false);
    if (!saving && !pending.size) { after = null; return Promise.resolve(go()); }
    return new Promise((resolve) => {
      const keep = el("button", { type: "button", class: "primary", text: saving ? "OK" : "Keep my changes" });
      const drop = el("button", { type: "button", text: "Discard them and go on" });
      const asked = document.activeElement;
      const finish = (v) => { box.hidden = true; box.replaceChildren(); resolve(v); };
      keep.addEventListener("click", () => { finish(false); if (!focusIf(asked) && !focusIf($("#pendingHead"))) focusIf($("#recordInput")); });
      drop.addEventListener("click", () => { pending.clear(); refused.clear(); general = []; status = []; after = null; mounted?.destroy(); mounted = null; reviewOpen = false; rev++; box.hidden = true; box.replaceChildren(); resolve(go()); if (!focusIf(asked)) focusIf($("#recordInput")); });
      box.replaceChildren(el("p", { id: "guardText", text: saving ? "A save is running. Wait until it has finished." : `You have ${pending.size} change${pending.size === 1 ? "" : "s"} that ${pending.size === 1 ? "is" : "are"} not saved. If you go on, ${pending.size === 1 ? "it is" : "they are"} lost.` }), el("div", { class: "actions" }, keep, saving ? null : drop));
      box.hidden = false;
      focusIf(keep);
    });
  }

  return { init, prepare, readFailed: () => { focusBack = ""; }, decorate, afterRender, guard, isActive: active, pendingCount: () => pending.size };
}

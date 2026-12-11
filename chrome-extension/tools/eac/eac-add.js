// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Einstein Activity Capture": the button "Add these people from here" under the Add list. The only file of this tool that asks for a change
// (through planCreate and the shared panel, both in shared/): everything else here is the page. The button shows only while "Allow changes to
// Salesforce" is on, and only when the signed-in person may create these rows (the object's field settings). The preview shows who is added
// (read by shared/org-write.js from the Ids, never from names on this page), needs the typed confirmation, and what Salesforce answers is only
// "accepted": afterwards the page's lists are read again and only who is then really in the configuration counts as added.
// Org text goes onto the page with textContent only. Nothing is stored. The rules and words are in eac-add-logic.js.
import { readAllowChanges, watchAllowChanges } from "../../shared/menu-settings.js";
import { planCreate, canUseAction, WriteError } from "../../shared/org-write.js";
import { mountChangePanel } from "../../shared/change-panel.js";
import {
  ADD_ACTION, ADD_OBJECT, MAX_PART, BUTTON_TEXT, NOT_TRIED_TEXT, MEANING_TEXT, UNSEEN_TEXT, PREVIEW_TEXT, READING_AGAIN_TEXT, AFTER_ADD_DONE,
  FOOTER_READ_ONLY, FOOTER_CHANGES, COMPARE_FIRST_TEXT, addView, partLine, addRecords, noAccessCountLine, judgeAdd, summaryAdd, addResultsCsv, needsLook, targetNote, collectParts, groupedId, accessLine, shownConfigName,
} from "./eac-add-logic.js";

const SETTINGS_MARK = "the extension's Settings";
const id15 = (v) => (v ? String(v).slice(0, 15) : "");
const num = (n) => Number(n).toLocaleString("en-US");

/** `deps`: { el, $, getApi() -> api, describeObject() -> promise of the describe of UserEmailCalendarSync, refresh() -> promise of the assignment rows read
 *            again (the page's lists are drawn again too), null when that failed, lockPage(on) (the page's picks and buttons cannot be used while a save runs),
 *            previewAgain() (the page makes the Add list again, for the people still to add), download(name, text, type) }. */
export function createAdder({ el, $, getApi, describeObject, refresh, lockPage, previewAgain, download }) {
  let epoch = 0, current = null, panel = null, saving = false, previewing = false, watcher = null, allowed = false, spoken = 0, partsDone = 0, keepParts = false;
  let anyway = false; // the tick "Add these people anyway" (people without access found): for one preview, off again when the picks, the configuration or the data change
  let result = null; // the result on the page: { at: Date, file: rows of the download, downloaded: bool, short: bool } or null
  let said = "", pulled = false, again = false, all = []; // the last text sent to the live region; pulled/again: see isHeld; all: the results of the parts so far
  // `${configuration}|${user}` of people a save was sent for (accepted, or the answer was lost) in this visit. They are not offered again, whatever a reading
  // of the org shows: "accepted" does not mean "in it" (the read after the save may be short, or Salesforce may add them a moment later), and sending again
  // could add them twice. After the person pulled the data again (`pulled`) the page can offer them again, but only when they tick the box (`again`).
  const sent = new Set();
  const doneBox = $("#eacAddDone"), speaker = $("#eacAddSay"), footer = $(".footer"), footerRead = FOOTER_READ_ONLY;

  const usable = (n) => !!n && n.isConnected && !n.disabled && !n.hidden && !n.closest("[hidden]") && !n.inert && !n.closest("[inert]") && n.checkVisibility?.() !== false;
  const lost = () => { const a = document.activeElement; return !a || a === document.body || !usable(a); };
  const focusIf = (n) => { if (!usable(n)) return false; n.focus(); return document.activeElement === n; };
  // One live region (#eacAddSay, always on the page) says each message once; the visible lines are not live themselves. The text goes in a moment
  // after the region was emptied, so the same sentence can be said again.
  const speak = (t) => { const mine = ++spoken; said = t || ""; speaker.textContent = ""; if (t) setTimeout(() => { if (mine === spoken) speaker.textContent = t; }, 60); };
  /** A preview that was dropped (another list, another configuration, the switch) must not leave "Preparing the preview…" in the live region. */
  const clearPreparing = () => { if (said === PREVIEW_TEXT) speak(""); if (current && current.status.textContent === PREVIEW_TEXT) { current.status.textContent = ""; current.status.hidden = true; } };

  function settingsNote() {
    const at = SETTINGS_LINE_TEXT().indexOf(SETTINGS_MARK);
    const link = el("a", { href: new URL("../../settings.html", import.meta.url).href, target: "_blank", rel: "noopener", text: SETTINGS_MARK });
    link.addEventListener("click", (e) => { try { if (globalThis.chrome?.runtime?.openOptionsPage) { e.preventDefault(); chrome.runtime.openOptionsPage(); } } catch { /* the plain link still works */ } });
    return [SETTINGS_LINE_TEXT().slice(0, at), link, SETTINGS_LINE_TEXT().slice(at + SETTINGS_MARK.length)];
  }
  const SETTINGS_LINE_TEXT = () => addView({ allowed: false }).why;

  function destroyPanel() {
    if (panel) { try { panel.handle?.destroy(); } catch { /* gone */ } }
    panel = null;
    if (current) { current.panelHost.replaceChildren(); current.panelHost.classList.remove("change-panel"); current.targetHost.replaceChildren(); }
  }
  const setFooter = (on) => { if (footer) footer.textContent = on ? FOOTER_CHANGES : footerRead; };

  /** A new Add list was made (or the old one is dropped): everything this part has drawn or is doing for the old one is dropped. A save under way is left to finish. */
  function mount(plan, host, slot) {
    epoch++;
    if (saving) { host.replaceChildren(el("p", { class: "help", text: "A save is still running. Wait for it to finish." })); return; }
    destroyPanel();
    if (!keepParts) { partsDone = 0; all = []; }
    keepParts = false;
    const status = el("p", { class: "hint eac-add-status", tabindex: "-1", hidden: true });
    const targetHost = el("div", { class: "eac-add-target-preview" });
    const panelHost = el("div", { class: "eac-add-panel" });
    const body = el("div", { class: "eac-add-body" });
    host.replaceChildren(el("div", { class: "eac-add" }, body, status, targetHost, panelHost));
    // `plan.items` is already without the people sent earlier in this visit (the page does that, see isHeld)
    current = { plan, items: plan.items, host, slot, body, status, targetHost, panelHost, button: null, compared: false };
    draw();
  }
  /** The page left the Add list (another kind of change, a new selection, new data): nothing is kept of it. */
  function drop() {
    epoch++;
    partsDone = 0; keepParts = false; all = [];
    clearPreparing(); // a preview that was still being made is dropped with it: it must not stay in the live region
    if (!saving) { destroyPanel(); current = null; }
  }
  /** Was a save sent for this person in this configuration earlier in this visit? Such people are not offered again unless `again()`. */
  const isHeld = (configId, userId) => sent.has(`${id15(configId)}|${id15(userId)}`);

  function clearButton(c) { c.button?.remove(); c.button = null; }
  const say = (t) => { if (!current) return; current.status.textContent = t; current.status.hidden = !t; speak(t); };

  async function draw({ refocus = false } = {}) {
    const mine = ++epoch, c = current;
    if (!c) return;
    const hadFocus = refocus || c.host.contains(document.activeElement);
    let on = false;
    try { on = (await readAllowChanges()) === true; } catch { /* off */ }
    if (mine !== epoch || current !== c) return;
    allowed = on;
    setFooter(on);
    const paint = (view, extra) => {
      c.body.replaceChildren();
      clearButton(c);
      if (view.state === "quiet") c.body.append(el("p", { class: "hint eac-add-quiet", tabindex: "-1" }, ...settingsNote()));
      else if (view.state !== "button") c.body.append(el("p", { class: "hint eac-add-why", tabindex: "-1", text: view.why }));
      else {
        const part = partLine({ done: partsDone, left: c.items.length });
        const btn = el("button", { type: "button", class: "primary eac-add-button", text: BUTTON_TEXT, onclick: () => preview() });
        c.button = btn;
        // Element.append prints a null argument as the word "null", so only real nodes go in.
        const note = targetNote(c.plan);
        const tick = note.needsTick ? el("input", { type: "checkbox", id: "eacAddCompared", onchange: (e) => { c.compared = e.target.checked; } }) : null;
        if (tick && c.compared) tick.checked = true;
        c.body.append(...[
          el("p", { class: "help eac-add-meaning", text: MEANING_TEXT }),
          el("p", { class: "help eac-add-unseen", text: UNSEEN_TEXT }),
          note.text ? el("p", { class: note.needsTick ? "eac-warn eac-add-target" : "help eac-add-target", text: note.text }) : null,
          tick ? el("label", { class: "check eac-add-compared", for: "eacAddCompared" }, tick, ` ${note.tick}`) : null,
          part.text ? el("p", { class: "help eac-add-part", text: part.text }) : null,
          accessLine(c.plan) ? el("p", { class: c.plan.noAccessIn || c.plan.accessUnknown ? "eac-warn eac-add-access" : "help eac-add-access", text: accessLine(c.plan) }) : null,
          el("p", { class: "eac-warn eac-add-nottried", text: NOT_TRIED_TEXT })].filter(Boolean));
        c.slot.append(btn); // beside the copy and download buttons
      }
      if (extra) extra();
      if (hadFocus && lost()) { if (!focusIf(c.button) && !focusIf(c.body.querySelector("[tabindex]"))) focusIf(c.status); }
    };
    if (!on) { paint(addView({ allowed: false })); return; }
    if (!c.items.length) { paint(addView({ allowed: true, access: { state: "read", can: { ok: true } }, count: 0 })); return; }
    paint(addView({ allowed: true, access: { state: "checking" }, count: c.items.length }));
    let access;
    try { access = { state: "read", can: canUseAction(ADD_ACTION, await describeObject()) }; } catch { access = { state: "unreadable" }; }
    if (mine !== epoch || current !== c) return;
    paint(addView({ allowed: true, access, count: c.items.length }));
  }

  async function preview() {
    const c = current, start = epoch;
    if (!c || saving || previewing || !c.button) return;
    const late = () => start !== epoch || current !== c;
    const note = targetNote(c.plan);
    // a typed Id nobody is in cannot be checked by this page: the person says they compared it before any preview is made
    if (note.needsTick && !c.compared) { say(COMPARE_FIRST_TEXT); focusIf($("#eacAddCompared")); return; }
    let on = false;
    try { on = (await readAllowChanges()) === true; } catch { /* off */ }
    if (late()) { clearPreparing(); return; }
    if (!on) { draw(); return; }
    previewing = true;
    destroyPanel();
    c.button.disabled = true;
    say(PREVIEW_TEXT);
    if (lost()) focusIf(c.status);
    const items = c.items.slice(0, MAX_PART);
    let plan = null, problem = "";
    try {
      plan = await planCreate(getApi(), { object: ADD_OBJECT, action: ADD_ACTION, records: addRecords(items, c.plan.targetId) });
    } catch (e) { problem = e instanceof WriteError ? e.plain : "The preview could not be made. If you have been away a while, reload the Salesforce tab and try again."; }
    previewing = false;
    if (late()) { clearPreparing(); return; } // dropped: the list, the configuration or the switch changed meanwhile; what was said while it was made is taken back
    c.button.disabled = false;
    if (!problem && (plan.action !== ADD_ACTION || id15(plan.target?.configId) !== id15(c.plan.targetId))) problem = "The preview is not about the configuration on this page, so nothing was added.";
    if (!problem && plan.counts.toSave === 0) problem = `Nobody can be added now. ${plan.rows.slice(0, 5).map((r) => `${r.name}: ${r.reason}`).join(" ")}`;
    if (problem) { say(problem); focusIf(c.status); return; }
    say("");
    // the configuration, said again in the preview: who is in it now, or that nobody is and the Id was compared by the person
    c.targetHost.replaceChildren(...[note.text ? el("p", { class: "help eac-add-target", text: note.needsTick ? `Typed Id ${groupedId(c.plan.targetId)}: nobody is in a configuration with this Id now, and this page cannot check that it exists. You said you compared it with Setup.` : note.text } ) : null].filter(Boolean));
    // the panel marks people without access row by row; this sentence says how many, right above it (the shared panel has no place for it)
    const marked = new Set(items.filter((i) => i.noAccess).map((i) => id15(i.userId)));
    const countLine = noAccessCountLine(plan.rows.filter((r) => r.status === "change" && marked.has(id15(r.userId))).length);
    if (countLine) c.targetHost.append(el("p", { class: "eac-warn eac-add-noaccess-count", text: countLine }));
    c.panelHost.classList.add("change-panel");
    const mineP = { handle: null, started: false };
    panel = mineP;
    const noName = c.plan.typedTarget === true && c.plan.targetKnown !== true; // a typed Id nobody is in has no name: "Unnamed configuration" would look like a name
    const handle = await mountChangePanel(c.panelHost, plan, {
      onPress: () => { mineP.started = true; saving = true; lockPage(true); },
      onAbort: () => { mineP.started = false; saving = false; lockPage(false); },
      onDone: (result) => finished(c, plan, items, result),
      describeValue: (f, side) => {
        if (side !== "new") return undefined;
        if (f.field === "AssignedId" && marked.has(id15(f.newText))) return "No access found, added anyway"; // the person was brought in with the tick: marked in the table too
        return f.field === "ConfigurationId" && c.plan.targetName ? (noName ? "Typed Id, no name known" : shownConfigName(c.plan.targetName)) : undefined;
      },
    });
    if (panel !== mineP || late()) { handle.destroy(); if (panel === mineP) destroyPanel(); return; } // the person moved on while the panel was being drawn
    mineP.handle = handle;
  }

  async function finished(c, plan, items, result) {
    // The panel with Salesforce's answer stays until the configuration was read again (or that failed).
    let anySent = false;
    for (const r of result.rows) if (r.status === "saved" || r.status === "unknown") { sent.add(`${id15(plan.target.configId)}|${id15(r.userId)}`); anySent = true; }
    if (anySent) { pulled = false; again = false; } // whoever was just sent is held until the person pulls the data again, and then only on a tick
    const note = el("p", { class: "hint", role: "status", tabindex: "-1", text: READING_AGAIN_TEXT });
    c.panelHost.append(note);
    let after = null;
    try { after = await refresh(); } catch { after = null; }
    note.remove();
    // a part is done when anything was sent in it; the next preview (made by the page) is for the people still to add
    const left = c.items.length - items.length, pl = partLine({ done: partsDone, left: c.items.length });
    const first = pl.part === 1, parted = pl.total > 1;
    // each part lists only its own people: the page's skipped people (already in it, inactive, ...) belong to the first part, because from the second on
    // the people of the parts before are "already in it" in the lists that were read again
    const rows = judgeAdd({ result, configId: plan.target.configId, after: Array.isArray(after) ? after : null, skipped: first ? c.plan.skipped : [], part: parted ? pl.part : null,
      noAccessIds: new Set(items.filter((i) => i.noAccess).map((i) => id15(i.userId))) }); // the mark comes from the preview, not from the read after the save
    const lostFocus = lost() || c.panelHost.contains(document.activeElement);
    all = collectParts(all, rows);
    const everyone = all.slice(); // what the download holds: every part so far, each person once, with the part number
    if (left > 0 && result.rows.some((r) => r.status === "saved" || r.status === "unknown" || r.status === "failed")) { partsDone++; keepParts = true; } else { partsDone = 0; all = []; }
    if (left <= 0) anyway = false; // the series is done: the tick does not carry over to the next preview
    drawResult(rows, { stopped: result.stopped, configName: c.plan.targetName, read: Array.isArray(after), more: left > 0, part: parted ? `Part ${pl.part} of ${pl.total}: ` : "", everyone: parted ? everyone : null, last: parted && left === 0 });
    destroyPanel();
    saving = false;
    lockPage(false);
    if (current === c) { clearButton(c); c.body.replaceChildren(el("p", { class: "hint", text: "This preview was used. Make a new preview to add more people." })); }
    const head = doneBox.querySelector("h3");
    // The summary is heard once: with the focus on the heading it comes with it (aria-describedby); only when the focus stays where it was, the live region says it.
    if (!(lostFocus && focusIf(head))) speak(summaryAdd(rows, { stopped: result.stopped, configName: c.plan.targetName }));
    previewAgain(); // the Add list is made again from the lists that were just read: it shows who is still to add, never the old one
  }

  function drawResult(rows, { stopped, configName, read, more, part, everyone, last }) {
    const summary = summaryAdd(rows, { stopped, configName });
    const look = needsLook(rows).length;
    const head = el("h3", { tabindex: "-1", "aria-describedby": "eacAddSummary", text: `${part}${look ? "Done: some people need a look" : "Done"}` });
    const file = everyone || rows; // with parts the file has every part so far, each person once, with the part number
    result = { at: new Date(), file, downloaded: false, label: everyone ? (last ? "Download the results of all parts (.csv)" : "Download the results of the parts so far (.csv)") : "Download the results (.csv)" };
    const dl = downloadButton(result);
    // a list, not a table: each person is one block that reads the same at 375 px and at 1280 px
    const table = el("ul", { class: "eac-results", "aria-label": "Result for each person" }, rows.map((r) => el("li", {},
      el("strong", { text: r.name }), " ", el("span", { class: r.kind === "added" ? "eac-ok" : "eac-result", text: `${r.result}.` }),
      el("div", { class: "how", text: r.words }),
      r.says ? el("div", { class: "how", text: `Salesforce says: ${r.says}` }) : null)));
    doneBox.replaceChildren(...[head, el("p", { class: "eac-summary", id: "eacAddSummary", text: summary }),
      last ? el("p", { class: "hint", text: `All parts together: ${summaryAdd(everyone, { stopped, configName })}` }) : null,
      el("p", { class: "hint", text: read ? AFTER_ADD_DONE : "The lists on this page could not be read again. Click Pull data again before you do anything else here." }),
      more ? el("p", { class: "hint", text: "More people are still to be added: a new preview for the next part is below." }) : null,
      table, el("div", { class: "actions" }, dl)].filter(Boolean));
    doneBox.hidden = false;
  }

  function downloadButton(r, text = r.label) {
    return el("button", { type: "button", class: "primary", text, onclick: () => { r.downloaded = true; download(`eac_add_results_${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}.csv`, addResultsCsv(r.file), "text/csv"); } });
  }
  /** The result on the page is about the moment of the save: when the person pulls the data again, picks other people, another configuration or another kind
   *  of change, it must not stay as if it were the present. It is taken away; but when the results were not downloaded yet, one short line with the download
   *  stays ("Results of the save at 14:32"), without any statement about who is in the configuration. A result that was downloaded is just removed. */
  function retireResult() {
    if (!result || doneBox.hidden) return;
    const inside = doneBox.contains(document.activeElement);
    if (result.downloaded) { doneBox.replaceChildren(); doneBox.hidden = true; result = null; return; }
    if (result.short) return; // already the short line
    result.short = true;
    const t = result.at, hhmm = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
    const btn = downloadButton(result, "Download these results (.csv)");
    doneBox.replaceChildren(el("p", { class: "hint eac-done-line", text: `Results of the save at ${hhmm}. They say what was true then, not necessarily now.` }), el("div", { class: "actions" }, btn));
    doneBox.hidden = false;
    if (inside) focusIf(btn);
  }

  /** Reads the switch, draws the footer and watches the switch. The page calls it once. */
  async function init() {
    allowed = (await readAllowChanges().catch(() => false)) === true;
    setFooter(allowed);
    watcher = watchAllowChanges(async () => {
      let on = false;
      try { on = (await readAllowChanges()) === true; } catch { /* off */ }
      const was = allowed; // after the read: two quick events would both see the old value before the read
      if (on === was) return;
      allowed = on;
      setFooter(on);
      epoch++; // an answer still on its way (a preview, the describe) is dropped
      if (!current || saving) return; // a panel with a save under way stays (the panel itself says so)
      const a = document.activeElement, refocus = lost() || current.host.contains(a);
      destroyPanel(); say(""); // an unused panel is dropped now
      draw({ refocus });
    });
    return watcher;
  }

  return {
    mount, drop, init, retireResult,
    isSaving: () => saving, isHeld,
    /** The tick "Add these people anyway" (people with no access found): only for one preview. */
    offeredAnyway: () => anyway,
    setAnyway: (on) => { anyway = on === true; },
    /** The page was pulled again: the people held back can now be offered again, but only when the person ticks the box. */
    pulledAgain: () => { pulled = true; again = false; },
    canOfferAgain: () => pulled,
    offeredAgain: () => pulled && again,
    setOfferAgain: (on) => { again = pulled && on === true; },
  };
}

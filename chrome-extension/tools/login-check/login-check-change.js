// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Why can't this user log in?": the buttons "Unfreeze this user" and "Unlock this user". The only file of this tool that asks for a change
// (through planUpdate and the shared panel, both in shared/): everything else here is the page. A button shows only while "Allow changes to
// Salesforce" is on, only for a state that was really read as true, and only when the signed-in person may do it (the field's describe).
// The preview shows who the user is (read by shared/org-write.js from the record's own UserId) and needs the typed confirmation.
// Org text goes onto the page with textContent only. Nothing is stored. The rules and words are in login-check-change-logic.js.
import { readAllowChanges, watchAllowChanges } from "../../shared/menu-settings.js";
import { planUpdate, canUseAction, WriteError } from "../../shared/org-write.js";
import { mountChangePanel } from "../../shared/change-panel.js";
import { FIXES, SETTINGS_LINE, statesToFix, pageView, stateLine, sameUser, refocusAfterSwitch, afterWords, alreadyWords, isOutOfDate, frozenNote, FOOTER_CHANGES, PREVIEW_TEXT, READING_AGAIN_TEXT } from "./login-check-change-logic.js";

const SETTINGS_MARK = "the extension's Settings";

/** `deps`: { el, $, getState() -> {api, facts, user}, describeUserLogin() -> promise, readAgain(user) -> promise of facts, show(facts) (draws them; calls update()),
 *            busy(on) (locks the user search while a save runs), later(text) (a sentence for a result that arrives after the person left) }. */
export function createFixer({ el, $, getState, describeUserLogin, readAgain, show, busy, later }) {
  let allowed = false, epoch = 0, previewNo = 0, panel = null, saving = false, watcher = null, keep = false, noteLines = [], statusText = "", outOfDate = false, spoken = 0;
  // `outOfDate`: the page's facts are known to be old (a change was tried and the user could not be read again). Every drawing respects it, until
  // the user is really read again (Find out why, or another user): no button, no "You can unfreeze them here", and a line next to the answer.
  const rows = $("#fixRows"), quiet = $("#fixQuiet"), status = $("#fixStatus"), host = $("#fixPanel"), done = $("#fixDone"), box = $("#fixBox"), footer = $("#footer");
  const staleEl = $("#staleNote"), speaker = $("#announceFix");
  const footerRead = footer.textContent;

  const usable = (n) => !!n && n.isConnected && !n.disabled && !n.hidden && !n.closest("[hidden]") && !n.inert && n.checkVisibility?.() !== false;
  const lost = () => { const a = document.activeElement; return !a || a === document.body || !usable(a); };
  const focusIf = (n) => { if (!usable(n)) return false; n.focus(); return document.activeElement === n; };
  // The one live region of these messages is #announceFix (always on the page, so a screen reader hears a change in it). The visible lines are not live
  // themselves: the same text would be said twice. The text is put in a moment after the region was emptied, so the same sentence can be said again.
  const speak = (t) => { const mine = ++spoken; speaker.textContent = ""; if (t) setTimeout(() => { if (mine === spoken) speaker.textContent = t; }, 60); };
  const say = (t) => { statusText = t; status.textContent = t; status.hidden = !t; speak(t); };
  const drawStale = (t) => { staleEl.textContent = t; staleEl.hidden = !t; };

  function settingsNote() {
    const at = SETTINGS_LINE_TEXT().indexOf(SETTINGS_MARK);
    const link = el("a", { href: new URL("../../settings.html", import.meta.url).href, target: "_blank", rel: "noopener", text: SETTINGS_MARK });
    link.addEventListener("click", (e) => { try { if (globalThis.chrome?.runtime?.openOptionsPage) { e.preventDefault(); chrome.runtime.openOptionsPage(); } } catch { /* the plain link still works */ } });
    return [SETTINGS_LINE_TEXT().slice(0, at), link, SETTINGS_LINE_TEXT().slice(at + SETTINGS_MARK.length)];
  }
  const SETTINGS_LINE_TEXT = () => SETTINGS_LINE;

  function drawNote() {
    done.replaceChildren(...noteLines.map((t, i) => el("p", { class: i === 0 ? "fixnote-first" : "", text: t })));
    done.hidden = !noteLines.length;
  }
  function destroyPanel() {
    if (panel) { try { panel.handle?.destroy(); } catch { /* gone */ } }
    panel = null;
    host.replaceChildren();
    host.classList.remove("change-panel");
  }
  function lockPicker(on) { if (saving !== on) { saving = on; busy(on); } }

  /** Everything this part has drawn or is doing is dropped (a different user, a new look-up, a new page). A save under way is left to finish. */
  function reset() {
    epoch++;
    if (saving) return;
    destroyPanel();
    noteLines = []; drawNote(); say(""); outOfDate = false; drawStale("");
    rows.replaceChildren(); quiet.hidden = true; box.hidden = true;
  }

  /** Draws the buttons again from the facts on the page. `refocus`: the person's focus was on something that this redraw takes away (the caller knows). */
  async function update({ refocus = false } = {}) {
    const mine = ++epoch;
    const { facts } = getState();
    const kept = keep; keep = false;
    if (!kept && !saving) { destroyPanel(); noteLines = []; drawNote(); say(""); outOfDate = false; } // a real read of the user ends "out of date"
    if (!facts) { rows.replaceChildren(); quiet.hidden = true; drawStale(""); box.hidden = !(saving || panel); return; }
    const hadFocus = refocus || rows.contains(document.activeElement) || quiet.contains(document.activeElement);
    const fixes = outOfDate ? [] : statesToFix(facts);
    let value;
    try { value = await readAllowChanges(); } catch { value = false; }
    if (mine !== epoch) return;
    allowed = value === true;
    footer.textContent = allowed ? FOOTER_CHANGES : footerRead;
    const draw = (access, info = null) => {
      const view = pageView(facts, { allowed, access, outOfDate });
      drawStale(view.stale);
      rows.replaceChildren(...view.rows.map((r) => el("div", { class: `fixrow ${r.state}` },
        r.state === "button" ? el("p", { class: "fixline", text: stateLine(r.key, facts.user.name) }) : null,
        r.state === "button" && r.key === "frozen" ? el("p", { class: "hint fixwhy", "data-note": "frozen", text: frozenNote(info, facts.orgTimeZone || undefined) }) : null,
        r.state === "button" ? el("button", { type: "button", class: "primary fixbtn", text: r.button, "data-action": r.action, onclick: () => preview(r.key, facts) }) : null,
        r.state !== "button" ? el("p", { class: "hint fixwhy", tabindex: "-1", text: r.why }) : null,
        r.state === "button" ? el("p", { class: "hint", text: "You see a preview first and confirm before anything is changed." }) : null)));
      quiet.hidden = !view.quiet;
      quiet.replaceChildren(...(view.quiet ? settingsNote() : []));
      box.hidden = !(view.rows.length || view.quiet || noteLines.length || panel || statusText);
      if (hadFocus && lost()) { if (!focusIf(rows.querySelector("button")) && !focusIf(quiet) && !focusIf(status) && !focusIf(rows.querySelector(".fixwhy"))) focusIf(done); }
    };
    if (!fixes.length || !allowed) { draw(null); return; }
    draw({ state: "checking" });
    let access;
    // When the login record was last changed and by whom: optional. If it cannot be read, that part is left out and nothing else is affected.
    const asked = fixes.some((f) => f.key === "frozen") && facts.userLogin.id ? readLastChanged(facts.userLogin.id).catch(() => null) : Promise.resolve(null);
    try {
      const d = await describeUserLogin();
      access = { state: "read", byAction: Object.fromEntries(FIXES.map((f) => [f.action, canUseAction(f.action, d)])) };
    } catch { access = { state: "unreadable" }; }
    if (mine !== epoch) return;
    draw(access); // the button does not wait for the optional read
    // When that read answers later, its sentence is added in place (the sentence about freezing on purpose was there from the start); the button is not drawn again.
    // A late answer is dropped when the person moved on (another user, a new look-up, a switch, a finished save): the epoch has changed then.
    asked.then((info) => {
      if (!info || mine !== epoch || getState().facts !== facts) return;
      const note = rows.querySelector('[data-note="frozen"]');
      if (note) note.textContent = frozenNote(info, facts.orgTimeZone || undefined);
    });
  }

  async function readLastChanged(id) {
    const { api } = getState();
    const r = (await api.query(`SELECT LastModifiedDate, LastModifiedBy.Name FROM UserLogin WHERE Id = '${id}'`)).records?.[0];
    return r && typeof r.LastModifiedDate === "string" ? { at: r.LastModifiedDate, by: r.LastModifiedBy?.Name || "" } : null;
  }

  async function preview(key, facts) {
    const fix = FIXES.find((f) => f.key === key), start = epoch, mineNo = ++previewNo;
    const { api, user } = getState();
    if (!fix || saving || getState().facts !== facts) return;
    const late = () => start !== epoch || getState().facts !== facts;
    let on = false;
    try { on = await readAllowChanges(); } catch { /* off */ }
    if (late()) return;
    if (!on) { update(); return; }
    destroyPanel(); noteLines = []; drawNote();
    say(PREVIEW_TEXT); box.hidden = false;
    for (const b of rows.querySelectorAll("button")) b.disabled = true;
    if (lost()) focusIf(status); // the button that was pressed is disabled now: the focus stays on the line that says what is going on
    let plan = null, problem = "";
    try {
      plan = await planUpdate(api, { object: "UserLogin", action: fix.action, changes: [{ id: facts.userLogin.id, values: { [fix.field]: false } }] });
    } catch (e) { problem = e instanceof WriteError ? e.plain : "The preview could not be made. If you have been away a while, reload the Salesforce tab and try again."; }
    if (late()) { if (mineNo === previewNo && statusText === PREVIEW_TEXT) say(""); return; } // dropped: another user, a new look-up or the switch changed meanwhile (whatever dropped it has cleared the line already; a newer preview's line is never cleared here)
    for (const b of rows.querySelectorAll("button")) b.disabled = false;
    const row = plan?.rows?.[0];
    if (!problem && plan && (plan.action !== fix.action || !sameUser(plan.target, facts.user.id))) problem = row?.status === "blocked" ? row.reason : "The preview is not about the user on this page, so nothing was changed.";
    if (!problem && plan && plan.counts.toSave !== 1) problem = row?.status === "unchanged" ? alreadyWords(fix, facts.user.name) : row?.reason || "There is nothing to save.";
    if (problem || !plan) { say(problem); focusIf(status); return; }
    say("");
    host.classList.add("change-panel");
    const mineP = { handle: null, key, user, started: false };
    panel = mineP;
    // The panel says when Save is pressed (before it reads the switch again), when the save could not start after all, and when it ended.
    const handle = await mountChangePanel(host, plan, {
      onPress: () => { mineP.started = true; lockPicker(true); },
      onAbort: () => { mineP.started = false; lockPicker(false); },
      onDone: (result) => finished(mineP, fix, facts, user, result),
    });
    if (panel !== mineP || late()) { handle.destroy(); if (panel === mineP) destroyPanel(); else if (!panel) { host.replaceChildren(); host.classList.remove("change-panel"); } return; } // the person moved on while the panel was being drawn
    mineP.handle = handle;
  }

  async function finished(p, fix, facts, user, result) {
    lockPicker(false);
    const row = result?.rows?.[0] || {};
    say(READING_AGAIN_TEXT); box.hidden = false; // the panel with the result stays until the user was read again (or that failed)
    let after = null;
    try { after = await readAgain(user); } catch { after = null; }
    const same = getState().user === user;
    say("");
    const lines = afterWords({ fix, status: row.status || "unknown", reason: row.reason || "", message: row.message || "", stopped: result?.stopped || null, after, name: user.name });
    if (!same) { later(`${user.name}: ${lines[0]}`); return; }
    const a = document.activeElement;
    const refocus = lost() || host.contains(a) || rows.contains(a); // the person's focus is on something this takes away (or nowhere): the note gets it
    // Facts the person read again meanwhile (Find out why) are newer than this change: they are not out of date.
    outOfDate = isOutOfDate(after) && getState().facts === facts;
    noteLines = lines;
    if (after) { keep = true; show(after); } // the page draws the new answer; update() keeps this text
    else { keep = true; update({ refocus }); } // the old answer is not offered as a base for another change
    destroyPanel(); // for one user the note says everything; the panel (count and name boxes, Confirm) has done its work
    box.hidden = false;
    drawNote();
    drawStale(outOfDate ? pageView(getState().facts, { allowed, access: null, outOfDate }).stale : "");
    if (refocus) focusIf(done) || focusIf(status);
    else speak(lines[0]); // focus stayed where the person put it: the note is said instead
  }

  async function init() {
    allowed = await readAllowChanges().catch(() => false) === true;
    watcher = watchAllowChanges(async () => {
      const { facts } = getState();
      let on = false;
      try { on = (await readAllowChanges()) === true; } catch { /* off */ }
      const was = allowed; // after the read: two quick events (off, off) would both see the old value before the read and both act
      if (on === was) return;
      allowed = on;
      // A preview that is being made or an unused panel is dropped now (it was made under the other setting) and the focus goes to what replaces it.
      const midPreview = !saving && (statusText === PREVIEW_TEXT || (!!panel && !panel.started));
      epoch++; // an answer still on its way (a preview, the describe) is dropped
      // The shared panel answers the same switch by itself; a panel that was taken away (destroy) does nothing any more, so this can drop it at once.
      const a = document.activeElement;
      // status: the line "Preparing the preview…" is where the focus was put when the button was pressed; the redraw takes it away like the others
      const refocus = refocusAfterSwitch({ midPreview, lost: lost(), holders: { host: host.contains(a), rows: rows.contains(a), quiet: quiet.contains(a), status: status.contains(a) } });
      if (midPreview) { destroyPanel(); say(""); }
      footer.textContent = on ? FOOTER_CHANGES : footerRead;
      if (facts) { keep = true; update({ refocus }); } // buttons appear or go; a panel with a save under way stays (the panel itself says so), an unused one says "turned off"
    });
    return watcher;
  }

  return { update, reset, init, isSaving: () => saving, isOutOfDate: () => outOfDate };
}

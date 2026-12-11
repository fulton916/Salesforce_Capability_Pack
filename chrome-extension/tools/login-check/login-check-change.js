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
import { FIXES, statesToFix, fixView, stateLine, sameUser, afterWords, frozenNote, FOOTER_CHANGES, PREVIEW_TEXT, READING_AGAIN_TEXT } from "./login-check-change-logic.js";

const SETTINGS_MARK = "the extension's Settings";

/** `deps`: { el, $, getState() -> {api, facts, user}, describeUserLogin() -> promise, readAgain(user) -> promise of facts, show(facts) (draws them; calls update()),
 *            busy(on) (locks the user search while a save runs), later(text) (a sentence for a result that arrives after the person left) }. */
export function createFixer({ el, $, getState, describeUserLogin, readAgain, show, busy, later }) {
  let allowed = false, epoch = 0, panel = null, saving = false, watcher = null, keep = false, noteLines = [], statusText = "";
  const rows = $("#fixRows"), quiet = $("#fixQuiet"), status = $("#fixStatus"), host = $("#fixPanel"), done = $("#fixDone"), box = $("#fixBox"), footer = $("#footer");
  const footerRead = footer.textContent;

  const usable = (n) => !!n && n.isConnected && !n.disabled && !n.hidden && !n.closest("[hidden]") && !n.inert && n.checkVisibility?.() !== false;
  const lost = () => { const a = document.activeElement; return !a || a === document.body || !usable(a); };
  const focusIf = (n) => { if (!usable(n)) return false; n.focus(); return document.activeElement === n; };
  const say = (t) => { statusText = t; status.textContent = t; status.hidden = !t; };

  function settingsNote() {
    const at = SETTINGS_LINE_TEXT().indexOf(SETTINGS_MARK);
    const link = el("a", { href: new URL("../../settings.html", import.meta.url).href, target: "_blank", rel: "noopener", text: SETTINGS_MARK });
    link.addEventListener("click", (e) => { try { if (globalThis.chrome?.runtime?.openOptionsPage) { e.preventDefault(); chrome.runtime.openOptionsPage(); } } catch { /* the plain link still works */ } });
    return [SETTINGS_LINE_TEXT().slice(0, at), link, SETTINGS_LINE_TEXT().slice(at + SETTINGS_MARK.length)];
  }
  const SETTINGS_LINE_TEXT = () => fixView({ userLogin: { state: "read", isFrozen: true } }, { allowed: false, access: null }).quiet;

  function drawNote() {
    done.replaceChildren(...noteLines.map((t, i) => el("p", { class: i === 0 ? "fixnote-first" : "", text: t })));
    done.hidden = !noteLines.length;
  }
  function destroyPanel() {
    if (panel) { try { panel.handle?.destroy(); } catch { /* gone */ } try { panel.watch?.disconnect(); } catch { /* gone */ } }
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
    noteLines = []; drawNote(); say("");
    rows.replaceChildren(); quiet.hidden = true; box.hidden = true;
  }

  async function update() {
    const mine = ++epoch;
    const { facts } = getState();
    const kept = keep; keep = false;
    if (!kept && !saving) { destroyPanel(); noteLines = []; drawNote(); say(""); }
    if (!facts) { rows.replaceChildren(); quiet.hidden = true; box.hidden = !(saving || panel); return; }
    const hadFocus = rows.contains(document.activeElement);
    const fixes = statesToFix(facts);
    let value;
    try { value = await readAllowChanges(); } catch { value = false; }
    if (mine !== epoch) return;
    allowed = value === true;
    footer.textContent = allowed ? FOOTER_CHANGES : footerRead;
    const draw = (access, info = null) => {
      const view = fixView(facts, { allowed, access });
      rows.replaceChildren(...view.rows.map((r) => el("div", { class: `fixrow ${r.state}` },
        r.state === "button" ? el("p", { class: "fixline", text: stateLine(r.key, facts.user.name) }) : null,
        r.state === "button" && r.key === "frozen" ? el("p", { class: "hint fixwhy", "data-note": "frozen", text: frozenNote(info, facts.orgTimeZone || undefined) }) : null,
        r.state === "button" ? el("button", { type: "button", class: "primary fixbtn", text: r.button, "data-action": r.action, onclick: () => preview(r.key, facts) }) : null,
        r.state !== "button" ? el("p", { class: "hint fixwhy", text: r.why }) : null,
        r.state === "button" ? el("p", { class: "hint", text: "You see a preview first and confirm before anything is changed." }) : null)));
      quiet.hidden = !view.quiet;
      quiet.replaceChildren(...(view.quiet ? settingsNote() : []));
      box.hidden = !(view.rows.length || view.quiet || noteLines.length || panel || statusText);
      if (hadFocus && lost()) { if (!focusIf(rows.querySelector("button")) && !focusIf(status) && !focusIf(quiet)) focusIf(done); }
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
    const fix = FIXES.find((f) => f.key === key), start = epoch;
    const { api, user } = getState();
    if (!fix || saving || getState().facts !== facts) return;
    const stale = () => start !== epoch || getState().facts !== facts;
    let on = false;
    try { on = await readAllowChanges(); } catch { /* off */ }
    if (stale()) return;
    if (!on) { update(); return; }
    destroyPanel(); noteLines = []; drawNote();
    say(PREVIEW_TEXT); box.hidden = false;
    for (const b of rows.querySelectorAll("button")) b.disabled = true;
    let plan = null, problem = "";
    try {
      plan = await planUpdate(api, { object: "UserLogin", action: fix.action, changes: [{ id: facts.userLogin.id, values: { [fix.field]: false } }] });
    } catch (e) { problem = e instanceof WriteError ? e.plain : "The preview could not be made. If you have been away a while, reload the Salesforce tab and try again."; }
    if (stale()) { if (statusText === PREVIEW_TEXT) say(""); return; } // dropped: another user, a new look-up or the switch changed meanwhile
    for (const b of rows.querySelectorAll("button")) b.disabled = false;
    const row = plan?.rows?.[0];
    if (!problem && plan && (plan.action !== fix.action || !sameUser(plan.target, facts.user.id))) problem = row?.status === "blocked" ? row.reason : "The preview is not about the user on this page, so nothing was changed.";
    if (!problem && plan && plan.counts.toSave !== 1) problem = row?.status === "unchanged" ? `${facts.user.name} ${fix.done} already. Press "Find out why" to read it again.` : row?.reason || "There is nothing to save.";
    if (problem || !plan) { say(problem); focusIf(status); return; }
    say("");
    host.classList.add("change-panel");
    const mineP = { handle: null, watch: null, key, user, started: false };
    panel = mineP;
    watchSaving(mineP);
    const handle = await mountChangePanel(host, plan, { onDone: (result) => finished(mineP, fix, facts, user, result) });
    if (panel !== mineP || stale()) { handle.destroy(); if (panel === mineP) destroyPanel(); return; } // the person moved on while the panel was being drawn
    mineP.handle = handle;
  }

  /** The panel shows its progress box while a save runs: lock the user search then, and unlock it when the box goes away again. */
  function watchSaving(p) {
    if (typeof MutationObserver !== "function") return;
    const sync = () => { const prog = host.querySelector(".cp-progress"); const on = !!prog && !prog.hidden; if (on) p.started = true; lockPicker(on); };
    p.watch = new MutationObserver(sync);
    p.watch.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
  }

  async function finished(p, fix, facts, user, result) {
    lockPicker(false);
    const row = result?.rows?.[0] || {};
    say(READING_AGAIN_TEXT); box.hidden = false;
    let after = null;
    try { after = await readAgain(user); } catch { after = null; }
    const same = getState().user === user;
    say("");
    const lines = afterWords({ fix, status: row.status || "unknown", reason: row.reason || "", message: row.message || "", stopped: result?.stopped || null, after, name: user.name });
    if (!same) { later(`${user.name}: ${lines[0]}`); return; }
    noteLines = lines;
    if (after) { keep = true; show(after); } // the page draws the new answer; update() keeps the panel and this text
    else for (const b of rows.querySelectorAll("button")) b.hidden = true; // the old answer is not offered as a base for another change
    box.hidden = false;
    drawNote();
    if (lost()) focusIf(done) || focusIf(status);
  }

  async function init() {
    allowed = await readAllowChanges().catch(() => false) === true;
    watcher = watchAllowChanges(async () => {
      const { facts } = getState();
      const was = allowed;
      let on = false;
      try { on = (await readAllowChanges()) === true; } catch { /* off */ }
      if (on === was) return;
      allowed = on;
      epoch++; // an answer still on its way (a preview, the describe) is dropped
      footer.textContent = on ? FOOTER_CHANGES : footerRead;
      if (facts) { keep = true; update(); } // buttons appear or go; a panel with a save under way stays (the panel itself says so), an unused one says "turned off"
    });
    return watcher;
  }

  return { update, reset, init, isSaving: () => saving };
}

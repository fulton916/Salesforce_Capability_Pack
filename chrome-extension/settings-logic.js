// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What the Settings page does when a switch (a tool's, or the developer tools one), a move or one of the two buttons ("Show all tools", "Put tools
// back in the default order") is used. Pure: no DOM, no storage of its own.
// `store` is a settings store (shared/menu-settings.js); `ui` is { draw(hiddenIds, orderIds, showDeveloper), say(text, bad) }.
//
// Rule: while saves are in flight the boxes show what the person clicked. When the LAST in-flight save
// finishes (worked or failed), every row is redrawn from store.getState() (queued behind the saves, so it
// is what is stored) and only then one status is shown: "Saved" if every save in that burst worked,
// otherwise the plain error. Nothing says "Saved" while a save is still running.

export const SAVE_ERROR = "Could not save this change. Try again.";

// The "Allow changes to Salesforce" switch. `ui` is { show(on), say(text, bad) }. After every try the box is set from what is
// really stored (read again, strictly: a failed read shows OFF), so a save that failed never leaves the box looking on.
export const ALLOW_SAVE_ERROR = "Could not save this setting. Changes to Salesforce stay as they were; the box shows what is stored now.";
export const ALLOW_UNREADABLE = "Could not read this setting, so changes to Salesforce are treated as off.";
// `canRead` (optional): an async function that throws when the stored switch cannot be read; the store itself answers "off" for that
// and cannot tell it from a real off. When it throws, the page opens with the box off and says ALLOW_UNREADABLE.
export function createAllowSwitch(store, ui, canRead) {
  let latest = 0;
  const readNow = async () => { try { return await store.getAllowChanges(); } catch { return false; } };
  return {
    async load() {
      let readable = true;
      try { await canRead?.(); } catch { readable = false; }
      ui.show(readable ? await readNow() : false);
      if (!readable) ui.say(ALLOW_UNREADABLE, true);
    },
    async set(on) {
      const mine = ++latest;
      let saved = true;
      try { await store.setAllowChanges(on === true); } catch { saved = false; }
      const real = await readNow();
      if (mine !== latest) return; // clicked again meanwhile; the later click says its own status
      ui.show(real);
      if (!saved || real !== (on === true)) ui.say(ALLOW_SAVE_ERROR, true);
      else ui.say(real ? "Saved. Changes to Salesforce are on." : "Saved. Changes to Salesforce are off.");
    },
  };
}

export function createSettingsPage(store, ui) {
  let inFlight = 0;   // saves started and not finished
  let failed = false; // a save failed since the last status was said
  let latest = 0;     // the newest settle(); older ones say nothing

  const savedText = () => (store.persistent ? "Saved" : "Changed (not kept: this page is not in the extension)");

  async function settle() {
    const mine = ++latest;
    let state = null;
    try { state = await store.getState(); } catch { /* keep what is shown */ }
    if (inFlight > 0 || mine !== latest) return; // the person clicked again meanwhile; a later burst will redraw and say its status
    // `failed` is cleared only here, once a status is actually said, so an error is never lost.
    const bad = failed;
    failed = false;
    if (state) ui.draw(state.hidden, state.order, state.showDeveloper);
    if (bad) ui.say(SAVE_ERROR, true); else ui.say(savedText());
  }

  async function save(job) {
    inFlight++;
    try { await job(); } catch { failed = true; }
    inFlight--;
    if (inFlight === 0) await settle();
  }

  return {
    // Show the stored state (first draw).
    async load() { const state = await store.getState(); ui.draw(state.hidden, state.order, state.showDeveloper); },
    toggle(id, on) { return save(() => store.setToolOn(id, on)); },
    showAll() { return save(() => store.showAll()); },
    // The "Show developer tools in the menu" switch.
    setShowDeveloper(on) { return save(() => store.setShowDeveloper(on)); },
    // Moves go through the same rule. `delta` is -1 (up) or 1 (down); `place` puts a tool at a place (0 = first).
    move(id, delta) { return save(() => store.moveTool(id, delta)); },
    place(id, index) { return save(() => store.placeTool(id, index)); },
    resetOrder() { return save(() => store.resetOrder()); },
  };
}

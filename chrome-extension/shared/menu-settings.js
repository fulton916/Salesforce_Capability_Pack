// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Which tools show in the toolbar menu, and in what order. This is the ONLY file in the extension that
// uses browser storage. It keeps three things, all in Chrome's local storage on this computer only (never
// synced, never sent anywhere):
//   `hiddenTools`         the ids of the tools the person turned off.
//   `toolOrder`           the ids of the tools in the order the person chose.
//   `showDeveloperTools`  true only if the person turned on the "Developer tools" group (see below).
//   `allowChanges`        true only if the person turned on "Allow changes to Salesforce" (see below).
// Nothing else is ever stored (no session id, host, org data or user names).
// `allowChanges` is the switch for everything that can change a Salesforce org (shared/org-write.js). It is stricter than the
// others: only exactly `true` is on; nothing but the person's own click on its box turns it on (not "Show developer tools",
// "Show all tools" or the order reset; no code sets it on install or update); a read that fails, or no browser storage,
// gives OFF, never the last value read. `readAllowChanges` is what org-write.js calls right before every request.
// Hidden tools are stored (not shown ones) so a tool added later is on by default. A tool missing from
// the saved order (added in a later version) goes at the end, in the default list's order. No saved order
// means the default order (the order of the tool list).
// A tool entry with `group: "developer"` is a developer tool: it shows in the menu only while
// `showDeveloperTools` is exactly true (missing, anything else, or unreadable = off). Every other entry is in
// the main group. There is still one saved order; moves act inside a tool's own group, so an order saved
// before groups existed gives the same menu.
// Outside the extension (the dev server) every tool shows in the default order and changes are kept in
// memory for the page session only. If a read fails, the getters give the last values read in this page
// session (or every tool on, in the default order, if none), and a change fails instead of saving over
// what could not be read.

export const HIDDEN_KEY = "hiddenTools";
export const ORDER_KEY = "toolOrder";
export const SHOW_DEV_KEY = "showDeveloperTools";
export const ALLOW_KEY = "allowChanges";

export const isDeveloper = (tool) => tool?.group === "developer";
// "main" or "developer".
export const groupOf = (tool) => (isDeveloper(tool) ? "developer" : "main");

// Keep only known tool ids, once each, in the tool list's order.
export function cleanHidden(list, tools) {
  const asked = new Set(Array.isArray(list) ? list.filter((x) => typeof x === "string") : []);
  return tools.map((t) => t.id).filter((id) => asked.has(id));
}

// Every tool id, once each, in the saved order: unknown ids and repeats are dropped, and tools the saved
// order does not name go at the end in the tool list's order. Anything that is not a list is "no order".
export function cleanOrder(list, tools) {
  const known = new Set(tools.map((t) => t.id));
  const seen = new Set();
  const out = [];
  if (Array.isArray(list)) {
    for (const id of list) {
      if (typeof id === "string" && known.has(id) && !seen.has(id)) { seen.add(id); out.push(id); }
    }
  }
  for (const t of tools) if (!seen.has(t.id)) { seen.add(t.id); out.push(t.id); }
  return out;
}

// The tools in the saved order (all of them; the entries are the tool list's own objects).
export function orderedTools(tools, order) {
  const byId = new Map(tools.map((t) => [t.id, t]));
  return cleanOrder(order, tools).map((id) => byId.get(id));
}

// The tools to draw in the menu: everything not hidden, in the saved order (default order with none).
// Developer tools are left out unless `showDeveloper` is exactly true (leaving it out means off).
// Unknown ids in `hidden` or `order` are ignored.
export function visibleTools(tools, hidden, order, showDeveloper = false) {
  const off = new Set(cleanHidden(hidden, tools));
  return orderedTools(tools, order).filter((t) => !off.has(t.id) && (showDeveloper === true || !isDeveloper(t)));
}

// What the menu draws: the main tools, then (under their own heading) the developer tools. Pure.
export function menuSections(tools, hidden, order, showDeveloper = false) {
  const shown = visibleTools(tools, hidden, order, showDeveloper);
  const main = shown.filter((t) => !isDeveloper(t));
  const developer = shown.filter(isDeveloper);
  return { main, developer, none: shown.length === 0, showDeveloperHeading: developer.length > 0 };
}

// The shown main tools, in the person's order, split under the section headings: a list of
// { id, label, tools }. Headings are drawn only when each section's tools sit next to each other in that order
// (always so in the default order). If the saved order mixes sections (or a tool has no known section), the
// answer is one group with no label (`id` and `label` null): a flat list, still in the person's order. Pure.
export function menuGroups(tools, sections) {
  const list = Array.isArray(tools) ? tools : [];
  if (list.length === 0) return [];
  const known = new Map((Array.isArray(sections) ? sections : []).map((s) => [s.id, s]));
  const flat = [{ id: null, label: null, tools: [...list] }];
  const groups = [];
  const closed = new Set();
  for (const tool of list) {
    const sec = known.get(tool?.section);
    if (!sec) return flat;
    const last = groups[groups.length - 1];
    if (last && last.id === sec.id) { last.tools.push(tool); continue; }
    if (closed.has(sec.id)) return flat; // the section came back after another one: mixed
    if (last) closed.add(last.id);
    groups.push({ id: sec.id, label: sec.label, tools: [tool] });
  }
  return groups;
}

// The tools that match what was typed in the menu's filter box. Case does not matter, and every word typed has
// to be found in the title, the description or the keywords (not the section labels: "field" would bring up a whole section). Nothing typed = all of them. Pure.
export function filterTools(tools, text) {
  const list = Array.isArray(tools) ? tools : [];
  const words = String(text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...list];
  return list.filter((t) => {
    const hay = [t.title, t.description, t.keywords].filter((x) => typeof x === "string").join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// The menu's demo (menu.html?demo=1), for looking at it in a normal browser tab. It exists only outside the
// extension: when `runtimeId` (chrome.runtime.id) is set, or could not be read, every demo parameter is ignored
// and this gives null. Otherwise: &page=home pretends a page that is not a record, &devtools=1 shows the
// developer tools, &off=1 pretends the tab is not Salesforce. Pure.
export function demoOptions(search, runtimeId) {
  const params = new URLSearchParams(search || "");
  if (runtimeId || params.get("demo") !== "1") return null;
  return { home: params.get("page") === "home", devtools: params.get("devtools") === "1", off: params.get("off") === "1" };
}

// What the Settings page draws. The developer section exists only if the list has a developer tool; its tool
// rows are listed only while the switch is on. Ids are in the saved order. Pure.
export function settingsSections(tools, order, showDeveloper = false) {
  const all = orderedTools(tools, order);
  const developer = all.filter(isDeveloper).map((t) => t.id);
  return {
    main: all.filter((t) => !isDeveloper(t)).map((t) => t.id),
    developer,
    hasDeveloperSection: developer.length > 0,
    listDeveloper: developer.length > 0 && showDeveloper === true,
  };
}

// The ids of the tools in the same group as `id`, in `order`. Empty if `id` is not a tool.
function groupIdsOf(order, tools, id) {
  const byId = new Map(tools.map((t) => [t.id, t]));
  const tool = byId.get(id);
  if (!tool) return [];
  const g = groupOf(tool);
  return order.filter((x) => byId.has(x) && groupOf(byId.get(x)) === g);
}

// Move `id` inside its own group so it ends at `toIndex` of that group (0 = first). Only the slots of that
// group's tools change; the other group's places stay as they are. Pure.
export function placeInGroup(order, tools, id, toIndex) {
  const ids = groupIdsOf(order, tools, id);
  if (!ids.includes(id)) return [...order];
  const next = moveInOrder(ids, id, toIndex);
  const slots = new Set(ids);
  let n = 0;
  return order.map((x) => (slots.has(x) ? next[n++] : x));
}

// Move `id` up (-1) or down (1) inside its own group. Moving past the group's first or last tool changes nothing.
export function moveInGroup(order, tools, id, delta) {
  const ids = groupIdsOf(order, tools, id);
  const from = ids.indexOf(id);
  if (from < 0) return [...order];
  const to = Math.max(0, Math.min(ids.length - 1, from + (Math.trunc(Number(delta)) || 0)));
  return to === from ? [...order] : placeInGroup(order, tools, id, to);
}

// Whether `id` is the first or last tool of its group (its up or down arrow is switched off).
export function groupEdges(order, tools, id) {
  const ids = groupIdsOf(order, tools, id);
  const i = ids.indexOf(id);
  return { first: i <= 0, last: i < 0 || i === ids.length - 1 };
}

// A drop of `dragId` on the row of `targetId` (before it, or after it if `after`): the place within the group
// to put it at, or null if the two are not in the same group (dragging across groups does nothing). Pure.
export function dropIndexInGroup(order, tools, dragId, targetId, after) {
  const ids = groupIdsOf(order, tools, dragId);
  const from = ids.indexOf(dragId);
  const target = ids.indexOf(targetId);
  if (from < 0 || target < 0) return null;
  let to = target + (after ? 1 : 0);
  if (from < to) to -= 1;
  return to;
}

// A copy of `order` with `id` moved so it ends at `toIndex` (0 = first). Pure.
export function moveInOrder(order, id, toIndex) {
  const from = order.indexOf(id);
  if (from < 0) return [...order];
  const out = order.filter((x) => x !== id);
  const to = Math.max(0, Math.min(out.length, Math.trunc(Number(toIndex)) || 0));
  out.splice(to, 0, id);
  return out;
}

function browserStorage() {
  try { return globalThis.chrome?.storage?.local || null; } catch { return null; }
}

// Dev server and tests only: a stand-in storage for the switch. Refused inside the real extension (chrome.runtime.id is set
// there, and when that cannot be read we assume we are in it), so no page address or other input can turn changes on there.
let devStorage = null;
export function useDevStorage(fake) {
  let inExtension = true;
  try { inExtension = !!globalThis.chrome?.runtime?.id; } catch { /* cannot tell: refuse */ }
  if (inExtension) throw new Error("A stand-in storage is not allowed inside the extension");
  devStorage = fake || null;
}

// The switch, read now. Exactly true is on; every other value, a failed read and no storage are off. Never cached.
export async function readAllowChanges(storage = devStorage || browserStorage()) {
  try {
    if (!storage) return false;
    const got = await storage.get(ALLOW_KEY);
    return got?.[ALLOW_KEY] === true;
  } catch { return false; }
}

// Tells an open page when the stored switch changes (the browser's storage change event, when it has one). The page must read the
// switch again with `readAllowChanges` when told; the event's own value is never used. Returns a function that stops listening.
export function watchAllowChanges(onChange) {
  let events = null;
  try { events = globalThis.chrome?.storage?.onChanged || null; } catch { /* no events here */ }
  if (typeof events?.addListener !== "function") return () => {};
  const listener = (changes, area) => { if (area === "local" && changes && ALLOW_KEY in changes) { try { onChange(); } catch { /* a page's own listener must not break the others */ } } };
  events.addListener(listener);
  return () => { try { events.removeListener(listener); } catch { /* already gone */ } };
}

// `storage` can be a fake for tests: { get(key | [keys]) -> {key: value}, set({key: value}) }, promise based.
// Pass null for "no storage". Leave it out to use the browser's.
export function createSettingsStore(tools, storage = browserStorage()) {
  let memory = [];
  let memoryOrder = cleanOrder(null, tools);
  let memoryDev = false;
  // Every read and save runs one after another, so quick changes each build on the one before.
  // A failed job rejects for its own caller only; the queue carries on.
  let tail = Promise.resolve();
  const queued = (job) => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };
  // Strict reads: throw if the browser cannot be read. Saves use these, so a list is never built
  // from a failed read.
  async function readStrict() {
    if (!storage) return cleanHidden(memory, tools);
    const got = await storage.get(HIDDEN_KEY);
    memory = cleanHidden(got?.[HIDDEN_KEY], tools);
    return [...memory];
  }
  async function readOrderStrict() {
    if (!storage) return [...memoryOrder];
    const got = await storage.get(ORDER_KEY);
    memoryOrder = cleanOrder(got?.[ORDER_KEY], tools);
    return [...memoryOrder];
  }
  async function readStateStrict() {
    if (!storage) return { hidden: cleanHidden(memory, tools), order: [...memoryOrder], showDeveloper: memoryDev };
    const got = await storage.get([HIDDEN_KEY, ORDER_KEY, SHOW_DEV_KEY]);
    memory = cleanHidden(got?.[HIDDEN_KEY], tools);
    memoryOrder = cleanOrder(got?.[ORDER_KEY], tools);
    memoryDev = got?.[SHOW_DEV_KEY] === true; // anything but exactly true is off
    return { hidden: [...memory], order: [...memoryOrder], showDeveloper: memoryDev };
  }
  // Never throw. On a failed read they give the last values read or saved in this page session,
  // or [] hidden (every main tool shows), the default order and developer tools off if there is none.
  async function read() {
    try { return await readStrict(); } catch { return [...memory]; }
  }
  async function readState() {
    try { return await readStateStrict(); } catch { return { hidden: [...memory], order: [...memoryOrder], showDeveloper: memoryDev }; }
  }
  async function write(ids) {
    const clean = cleanHidden(ids, tools);
    if (storage) await storage.set({ [HIDDEN_KEY]: clean });
    memory = clean;
    return [...clean];
  }
  async function writeOrder(ids) {
    const clean = cleanOrder(ids, tools);
    if (storage) await storage.set({ [ORDER_KEY]: clean });
    memoryOrder = clean;
    return [...clean];
  }
  async function writeDev(on) {
    if (storage) await storage.set({ [SHOW_DEV_KEY]: on });
    memoryDev = on;
    return on;
  }
  const store = {
    persistent: !!storage,
    getHidden() { return queued(read); },
    // The hidden ids, the full order and the developer switch, read together.
    getState() { return queued(readState); },
    getShowDeveloper() { return queued(async () => (await readState()).showDeveloper); },
    // Turns the developer tools group on or off. Only true or false is accepted. Throws (and changes nothing)
    // if the browser refuses the save.
    setShowDeveloper(on) {
      return queued(async () => {
        if (typeof on !== "boolean") throw new TypeError("showDeveloperTools must be true or false");
        return writeDev(on);
      });
    },
    // "Allow changes to Salesforce". Strict: a failed read is OFF (never the last value). Not part of getState.
    getAllowChanges() { return queued(() => readAllowChanges(storage)); },
    // Same value, but a read that fails throws (for the Settings page to tell "cannot read" from "off"). Never used to allow anything.
    getAllowChangesStrict() { return queued(async () => (storage ? (await storage.get(ALLOW_KEY))?.[ALLOW_KEY] === true : false)); },
    // Only a real boolean is accepted. Throws (and changes nothing) if there is no storage or the browser refuses the save.
    setAllowChanges(on) {
      return queued(async () => {
        if (typeof on !== "boolean") throw new TypeError("allowChanges must be true or false");
        if (!storage) throw new Error("This page cannot keep the setting");
        await storage.set({ [ALLOW_KEY]: on });
        return on;
      });
    },
    getOrder() { return queued(async () => (await readState()).order); },
    // Saves the list. Throws if the browser refuses; the stored value then stays as it was.
    setHidden(ids) { return queued(() => write(ids)); },
    // Throws (and stores nothing) if the current list cannot be read.
    setToolOn(id, on) {
      return queued(async () => {
        const hidden = new Set(await readStrict());
        if (on) hidden.delete(id); else hidden.add(id);
        return write([...hidden]);
      });
    },
    showAll() { return queued(() => write([])); },
    // Move one tool up (delta -1) or down (delta 1) inside its own group. Throws (and stores nothing) if the
    // current order cannot be read. Moving past either end of the group changes nothing.
    moveTool(id, delta) {
      return queued(async () => {
        const order = await readOrderStrict();
        const next = moveInGroup(order, tools, id, delta);
        if (next.join("\n") === order.join("\n")) return order;
        return writeOrder(next);
      });
    },
    // Put one tool at a place inside its own group (0 = first), for dragging.
    placeTool(id, toIndex) {
      return queued(async () => {
        const order = await readOrderStrict();
        if (!order.includes(id)) return order;
        const next = placeInGroup(order, tools, id, toIndex);
        if (next.join("\n") === order.join("\n")) return order;
        return writeOrder(next);
      });
    },
    // Back to the default order, for both groups. Does not touch which tools are on or off.
    resetOrder() { return queued(() => writeOrder(null)); },
  };
  return store;
}

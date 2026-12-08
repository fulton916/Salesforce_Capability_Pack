// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Which tools show in the toolbar menu, and in what order. This is the ONLY file in the extension that
// uses browser storage. It keeps two things, both in Chrome's local storage on this computer only (never
// synced, never sent anywhere):
//   `hiddenTools`  the ids of the tools the person turned off.
//   `toolOrder`    the ids of the tools in the order the person chose.
// Nothing else is ever stored (no session id, host, org data or user names).
// Hidden tools are stored (not shown ones) so a tool added later is on by default. A tool missing from
// the saved order (added in a later version) goes at the end, in the default list's order. No saved order
// means the default order (the order of the tool list).
// Outside the extension (the dev server) every tool shows in the default order and changes are kept in
// memory for the page session only. If a read fails, the getters give the last values read in this page
// session (or every tool on, in the default order, if none), and a change fails instead of saving over
// what could not be read.

export const HIDDEN_KEY = "hiddenTools";
export const ORDER_KEY = "toolOrder";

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
// Unknown ids in `hidden` or `order` are ignored.
export function visibleTools(tools, hidden, order) {
  const off = new Set(cleanHidden(hidden, tools));
  return orderedTools(tools, order).filter((t) => !off.has(t.id));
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

// `storage` can be a fake for tests: { get(key | [keys]) -> {key: value}, set({key: value}) }, promise based.
// Pass null for "no storage". Leave it out to use the browser's.
export function createSettingsStore(tools, storage = browserStorage()) {
  let memory = [];
  let memoryOrder = cleanOrder(null, tools);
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
    if (!storage) return { hidden: cleanHidden(memory, tools), order: [...memoryOrder] };
    const got = await storage.get([HIDDEN_KEY, ORDER_KEY]);
    memory = cleanHidden(got?.[HIDDEN_KEY], tools);
    memoryOrder = cleanOrder(got?.[ORDER_KEY], tools);
    return { hidden: [...memory], order: [...memoryOrder] };
  }
  // Never throw. On a failed read they give the last values read or saved in this page session,
  // or [] hidden (every tool shows) and the default order if there is none.
  async function read() {
    try { return await readStrict(); } catch { return [...memory]; }
  }
  async function readState() {
    try { return await readStateStrict(); } catch { return { hidden: [...memory], order: [...memoryOrder] }; }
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
  const store = {
    persistent: !!storage,
    getHidden() { return queued(read); },
    // The hidden ids and the full order, read together.
    getState() { return queued(readState); },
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
    // Move one tool up (delta -1) or down (delta 1) in the saved order. Throws (and stores nothing) if the
    // current order cannot be read. Moving past either end changes nothing.
    moveTool(id, delta) {
      return queued(async () => {
        const order = await readOrderStrict();
        const from = order.indexOf(id);
        if (from < 0) return order;
        const step = Math.trunc(Number(delta)) || 0;
        const to = Math.max(0, Math.min(order.length - 1, from + step));
        if (to === from) return order;
        return writeOrder(moveInOrder(order, id, to));
      });
    },
    // Put one tool at a place in the saved order (0 = first), for dragging.
    placeTool(id, toIndex) {
      return queued(async () => {
        const order = await readOrderStrict();
        if (!order.includes(id)) return order;
        const next = moveInOrder(order, id, toIndex);
        if (next.join("\n") === order.join("\n")) return order;
        return writeOrder(next);
      });
    },
    // Back to the default order. Does not touch which tools are on or off.
    resetOrder() { return queued(() => writeOrder(null)); },
  };
  return store;
}

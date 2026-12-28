// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the Settings page and the tool list. Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { TOOLS, SECTIONS } from "../shared/tool-list.js";
import { HIDDEN_KEY, ORDER_KEY, SHOW_DEV_KEY, cleanHidden, cleanOrder, orderedTools, moveInOrder, visibleTools, createSettingsStore, isDeveloper, menuSections, settingsSections, menuGroups, filterTools, demoOptions, moveInGroup, placeInGroup, groupEdges, dropIndexInGroup } from "../shared/menu-settings.js";
import { createSettingsPage } from "../settings-logic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(ext(f), "utf-8");

// Every tool id, and the ones in the main group (the menu without the developer switch). Derived from the list,
// so adding a tool does not mean editing a number or a list here.
const IDS = TOOLS.map((t) => t.id);
const MAIN = TOOLS.filter((t) => !isDeveloper(t)).map((t) => t.id);
// The hidden list (and the saved order) always come back in the tool list's own order.
const L = (...ids) => IDS.filter((id) => ids.includes(id));
const without = (list, ...ids) => list.filter((id) => !ids.includes(id));

// What a fake storage hands back for a key or a list of keys (copies, like the browser).
function pickKeys(data, key) {
  const out = {};
  for (const k of Array.isArray(key) ? key : [key]) if (k in data) out[k] = Array.isArray(data[k]) ? [...data[k]] : data[k];
  return out;
}

// A fake chrome.storage.local that records what it was asked.
function fakeStorage(initial = {}, { failGet = false, failSet = false } = {}) {
  const data = { ...initial };
  const calls = { get: [], set: [] };
  return {
    data, calls,
    async get(key) { calls.get.push(key); if (failGet) throw new Error("no"); return pickKeys(data, key); },
    async set(obj) { calls.set.push(obj); if (failSet) throw new Error("no"); Object.assign(data, obj); },
  };
}

function walkJs(dir, rel = "") {
  const out = [];
  for (const name of readdirSync(path.join(dir, rel))) {
    const r = rel ? `${rel}/${name}` : name;
    if (["tests", "node_modules", "dev", "samples"].includes(name) && !rel) continue;
    if (statSync(path.join(dir, r)).isDirectory()) out.push(...walkJs(dir, r));
    else if (/\.(js|mjs|html)$/.test(name)) out.push(r);
  }
  return out;
}

export async function run(test) {
  await test("settings: the tool list has unique ids, the main tools first and the developer tools last, each with a page, title and description", () => {
    assert.equal(new Set(IDS).size, IDS.length);
    assert.deepEqual(IDS.slice(0, MAIN.length), MAIN, "the main tools come first, the developer tools last");
    for (const t of TOOLS) assert.ok(t.group === undefined || t.group === "developer", `${t.id} group`);
    for (const t of TOOLS) {
      assert.ok(t.page === `tools/${t.id}/${t.id}.html`, t.id);
      assert.ok(t.title && t.description);
    }
  });

  await test("settings: visibleTools with none hidden, some hidden, all hidden", () => {
    assert.deepEqual(visibleTools(TOOLS, []).map((t) => t.id), MAIN);
    assert.deepEqual(visibleTools(TOOLS, ["hierarchy", "page-details"]).map((t) => t.id), without(MAIN, "hierarchy", "page-details"));
    assert.deepEqual(visibleTools(TOOLS, IDS), []);
  });

  await test("settings: visibleTools ignores unknown ids and bad input, and keeps the order", () => {
    assert.deepEqual(visibleTools(TOOLS, ["nope", 7, null, "user-access"]).map((t) => t.id), without(MAIN, "user-access"));
    for (const bad of [undefined, null, "user-access", { a: 1 }, 5]) assert.equal(visibleTools(TOOLS, bad).length, MAIN.length);
    assert.deepEqual(cleanHidden(["page-details", "page-details", "x", "compare-groups"], TOOLS), ["compare-groups", "page-details"]);
    const copy = visibleTools(TOOLS, ["hierarchy"]);
    assert.equal(copy[3], TOOLS.find((t) => t.id === MAIN[3]), "entries are the same objects, in the same order");
  });

  await test("settings store: reads and writes only hiddenTools; unknown ids are dropped both ways", async () => {
    const st = fakeStorage({ [HIDDEN_KEY]: ["flow-usage", "ghost", 3], other: "x" });
    const store = createSettingsStore(TOOLS, st);
    assert.equal(HIDDEN_KEY, "hiddenTools");
    assert.deepEqual(await store.getHidden(), ["flow-usage"]);
    assert.deepEqual(await store.setHidden(["page-details", "ghost", "flow-usage"]), L("flow-usage", "page-details"));
    assert.deepEqual(st.data[HIDDEN_KEY], L("flow-usage", "page-details"));
    assert.deepEqual(st.calls.get, ["hiddenTools", "hiddenTools"].slice(0, st.calls.get.length));
    for (const call of st.calls.set) assert.deepEqual(Object.keys(call), ["hiddenTools"]);
    assert.equal(st.data.other, "x", "other keys are untouched");
  });

  await test("settings store: turning one tool off and on, and Show all tools", async () => {
    const st = fakeStorage();
    const store = createSettingsStore(TOOLS, st);
    assert.deepEqual(await store.getHidden(), []);
    await store.setToolOn("hierarchy", false);
    await store.setToolOn("user-access", false);
    assert.deepEqual(st.data[HIDDEN_KEY], L("user-access", "hierarchy"));
    await store.setToolOn("hierarchy", true);
    assert.deepEqual(st.data[HIDDEN_KEY], ["user-access"]);
    await store.setToolOn("user-access", false); // already off: no repeat
    assert.deepEqual(st.data[HIDDEN_KEY], ["user-access"]);
    await store.showAll();
    assert.deepEqual(st.data[HIDDEN_KEY], []);
    assert.deepEqual(Object.keys(st.data), ["hiddenTools"], "nothing else is stored");
  });

  await test("settings store: a stored value that is not a list counts as nothing hidden", async () => {
    for (const junk of ["page-details", 4, { a: 1 }, null]) {
      const store = createSettingsStore(TOOLS, fakeStorage({ [HIDDEN_KEY]: junk }));
      assert.deepEqual(await store.getHidden(), []);
    }
  });

  await test("settings store: a failed read shows every tool; a failed save throws and changes nothing", async () => {
    const bad = createSettingsStore(TOOLS, fakeStorage({ [HIDDEN_KEY]: ["hierarchy"] }, { failGet: true }));
    assert.deepEqual(await bad.getHidden(), []);
    assert.equal(visibleTools(TOOLS, await bad.getHidden()).length, MAIN.length);
    const st = fakeStorage({ [HIDDEN_KEY]: ["hierarchy"] }, { failSet: true });
    const store = createSettingsStore(TOOLS, st);
    await assert.rejects(() => store.setToolOn("user-access", false));
    assert.deepEqual(await store.getHidden(), ["hierarchy"], "the saved list stays as it was");
  });

  // A fake storage whose get fails on the listed call numbers (1-based) and otherwise works.
  const flakyGet = (initial, failOn) => {
    const data = { ...initial };
    let n = 0;
    return {
      data,
      async get(key) { if (failOn.includes(++n)) throw new Error("no"); return pickKeys(data, key); },
      async set(obj) { Object.assign(data, obj); },
    };
  };

  await test("settings store: a failed read before a switch change throws and leaves the stored list alone", async () => {
    const st = flakyGet({ [HIDDEN_KEY]: L("hierarchy", "flow-usage") }, [1]);
    const store = createSettingsStore(TOOLS, st);
    await assert.rejects(() => store.setToolOn("user-access", false));
    assert.deepEqual(st.data[HIDDEN_KEY], L("hierarchy", "flow-usage"));
    await store.setToolOn("user-access", false); // the next try reads fine and saves
    assert.deepEqual(st.data[HIDDEN_KEY], L("user-access", "hierarchy", "flow-usage"));
  });

  await test("settings store: getHidden after a failed read gives the last good list; with none, an empty list", async () => {
    const st = flakyGet({ [HIDDEN_KEY]: L("hierarchy", "flow-usage") }, [2]);
    const store = createSettingsStore(TOOLS, st);
    assert.deepEqual(await store.getHidden(), L("hierarchy", "flow-usage"));
    assert.deepEqual(await store.getHidden(), L("hierarchy", "flow-usage"), "the read fails; the last good list comes back");
    const first = createSettingsStore(TOOLS, flakyGet({ [HIDDEN_KEY]: ["hierarchy"] }, [1]));
    assert.deepEqual(await first.getHidden(), [], "no earlier good read: every tool shows");
  });

  await test("settings page: a failed read during a switch change says the error and draws the last good list", async () => {
    const st = flakyGet({ [HIDDEN_KEY]: L("hierarchy", "flow-usage") }, [2, 3]);
    const store = createSettingsStore(TOOLS, st);
    const draws = [], says = [];
    const page = createSettingsPage(store, { draw: (h) => draws.push([...h]), say: (text, bad) => says.push({ text, bad: !!bad }) });
    await page.load(); // read 1 works
    await page.toggle("user-access", false); // reads 2 and 3 fail
    assert.deepEqual(st.data[HIDDEN_KEY], L("hierarchy", "flow-usage"));
    assert.deepEqual(draws.at(-1), L("hierarchy", "flow-usage"));
    assert.deepEqual(says, [{ text: "Could not save this change. Try again.", bad: true }]);
  });

  // A fake storage whose get and set take a while (10-20 ms, varying), like the browser's.
  const slowStorage = (initial = {}, { failSetOn = [] } = {}) => {
    const data = { ...initial };
    let n = 0, sets = 0;
    const wait = () => new Promise((r) => setTimeout(r, 10 + (n++ % 3) * 5));
    return {
      data,
      async get(key) { await wait(); return pickKeys(data, key); },
      async set(obj) {
        const k = ++sets;
        await wait();
        if (failSetOn.includes(k)) throw new Error("no");
        Object.assign(data, obj);
      },
    };
  };

  await test("settings store: quick changes started together are all stored", async () => {
    const st = slowStorage();
    const store = createSettingsStore(TOOLS, st);
    const done = await Promise.all([
      store.setToolOn("user-access", false),
      store.setToolOn("hierarchy", false),
      store.setToolOn("flow-usage", false),
    ]);
    assert.deepEqual(st.data[HIDDEN_KEY], L("user-access", "hierarchy", "flow-usage"));
    assert.deepEqual(done[2], L("user-access", "hierarchy", "flow-usage"), "each save builds on the one before");
    assert.deepEqual(await store.getHidden(), L("user-access", "hierarchy", "flow-usage"));
    const all = store.showAll(); // goes through the same queue
    const again = store.setToolOn("page-details", false);
    await Promise.all([all, again]);
    assert.deepEqual(st.data[HIDDEN_KEY], ["page-details"], "Show all tools runs in click order");
  });

  await test("settings store: on and off for the same tool, started together, ends in the last asked state", async () => {
    const st = slowStorage({ [HIDDEN_KEY]: ["hierarchy"] });
    const store = createSettingsStore(TOOLS, st);
    await Promise.all([
      store.setToolOn("hierarchy", true),
      store.setToolOn("hierarchy", false),
      store.setToolOn("hierarchy", true),
      store.setToolOn("record-access", false),
      store.setToolOn("record-access", true),
      store.setToolOn("record-access", false),
    ]);
    assert.deepEqual(st.data[HIDDEN_KEY], ["record-access"]);
  });

  await test("settings store: one failed save in the middle throws to its caller and loses nothing else", async () => {
    const st = slowStorage({}, { failSetOn: [2] });
    const store = createSettingsStore(TOOLS, st);
    const results = await Promise.allSettled([
      store.setToolOn("compare-groups", false),
      store.setToolOn("user-access", false), // this save fails
      store.setToolOn("flow-usage", false),
    ]);
    assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
    assert.deepEqual(st.data[HIDDEN_KEY], L("compare-groups", "flow-usage"), "the failed one is not stored, the others are");
    assert.deepEqual(await store.getHidden(), L("compare-groups", "flow-usage"));
    await store.setToolOn("user-access", false); // the queue still works afterwards
    assert.deepEqual(st.data[HIDDEN_KEY], L("compare-groups", "user-access", "flow-usage"));
  });

  // The page's behaviour (settings-logic.js) run for real over the real store and a slow fake storage.
  // `boxes` is what the person sees: a click sets a box at once, draw() sets them from a list.
  function rig({ failSetOn = [], initial = {} } = {}) {
    const raw = slowStorage(initial, { failSetOn });
    const log = [];
    const storage = {
      data: raw.data,
      get: (k) => raw.get(k),
      async set(o) { try { await raw.set(o); } finally { log.push("set-done"); } },
    };
    const store = createSettingsStore(TOOLS, storage);
    const boxes = Object.fromEntries(IDS.map((id) => [id, true]));
    const draws = [], says = [];
    const page = createSettingsPage(store, {
      draw(hidden) { draws.push([...hidden]); for (const id of IDS) boxes[id] = !hidden.includes(id); log.push("draw"); },
      say(text, bad) { says.push({ text, bad: !!bad }); log.push("say"); },
    });
    const pending = [];
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    return {
      st: storage, boxes, draws, says, log, page,
      async toggle(id, on, wait = 3) { boxes[id] = on; pending.push(page.toggle(id, on)); await pause(wait); },
      async showAll(wait = 3) { pending.push(page.showAll()); await pause(wait); },
      done: async () => { await Promise.all(pending); await pause(80); },
      shownHidden: () => IDS.filter((id) => !boxes[id]),
    };
  }
  const stored = (r) => r.st.data[HIDDEN_KEY] ?? [];

  await test("settings page: Show all tools, then two quick switches off: the boxes end as stored", async () => {
    const r = rig({ initial: { [HIDDEN_KEY]: L("hierarchy", "record-access", "compare-groups") } });
    await r.showAll();
    await r.toggle("flow-usage", false);
    await r.toggle("page-details", false);
    await r.done();
    assert.deepEqual(stored(r), L("flow-usage", "page-details"));
    assert.deepEqual(r.draws.at(-1), L("flow-usage", "page-details"));
    assert.deepEqual(r.shownHidden(), L("flow-usage", "page-details"));
    assert.deepEqual(r.says, [{ text: "Saved", bad: false }]);
  });

  await test("settings page: a switch, Show all tools, then another switch", async () => {
    const r = rig();
    await r.toggle("user-access", false);
    await r.showAll();
    await r.toggle("hierarchy", false);
    await r.done();
    assert.deepEqual(stored(r), ["hierarchy"]);
    assert.deepEqual(r.draws.at(-1), ["hierarchy"]);
    assert.deepEqual(r.shownHidden(), ["hierarchy"]);
    assert.equal(r.says.length, 1);
  });

  await test("settings page: quick on, off, on, off on the same switch ends as the last click", async () => {
    const r = rig();
    for (const on of [false, true, false, true, false]) await r.toggle("flow-usage", on, 2);
    await r.done();
    assert.deepEqual(stored(r), ["flow-usage"]);
    assert.deepEqual(r.draws.at(-1), ["flow-usage"]);
    assert.deepEqual(r.shownHidden(), ["flow-usage"]);
    const r2 = rig({ initial: { [HIDDEN_KEY]: ["flow-usage"] } });
    for (const on of [true, false, true]) await r2.toggle("flow-usage", on, 2);
    await r2.done();
    assert.deepEqual(stored(r2), []);
    assert.deepEqual(r2.shownHidden(), []);
  });

  await test("settings page: one save failing in the middle of a burst: boxes match storage, only the error is shown", async () => {
    const r = rig({ failSetOn: [2] });
    await r.toggle("compare-groups", false);
    await r.toggle("user-access", false); // this save fails
    await r.toggle("flow-usage", false);
    await r.done();
    assert.deepEqual(stored(r), L("compare-groups", "flow-usage"));
    assert.deepEqual(r.draws.at(-1), stored(r));
    assert.deepEqual(r.shownHidden(), stored(r), "the box that failed is ticked again");
    assert.deepEqual(r.says, [{ text: "Could not save this change. Try again.", bad: true }]);
    // the next burst starts clean
    await r.toggle("page-details", false);
    await r.done();
    assert.deepEqual(r.says.at(-1), { text: "Saved", bad: false });
    assert.equal(r.says.length, 2);
  });

  await test("settings page: a save fails, a click lands while the final read is pending: the error is still said", async () => {
    const data = {};
    let sets = 0, gate = null, reached = null;
    const storage = {
      data,
      async get(key) {
        if (gate && sets >= 1) { const g = gate; gate = null; reached(); await g; }
        return pickKeys(data, key);
      },
      async set(obj) { if (++sets === 1) throw new Error("no"); Object.assign(data, obj); },
    };
    const store = createSettingsStore(TOOLS, storage);
    const draws = [], says = [];
    const page = createSettingsPage(store, { draw: (h) => draws.push([...h]), say: (text, bad) => says.push({ text, bad: !!bad }) });
    let open;
    gate = new Promise((r) => { open = r; }); // used by the first read after the failed save
    const atGate = new Promise((r) => { reached = r; });
    const first = page.toggle("hierarchy", false); // its save fails; its final read waits at the gate
    await atGate;
    const second = page.toggle("user-access", false); // lands while that read is pending
    open();
    await Promise.all([first, second]);
    assert.deepEqual(says, [{ text: "Could not save this change. Try again.", bad: true }]);
    assert.deepEqual(data[HIDDEN_KEY], ["user-access"]);
    assert.deepEqual(draws.at(-1), data[HIDDEN_KEY]);
  });

  await test("settings page: a failing Show all tools shows the error and the stored list", async () => {
    const r = rig({ failSetOn: [1], initial: { [HIDDEN_KEY]: ["hierarchy"] } });
    await r.showAll();
    await r.done();
    assert.deepEqual(r.says, [{ text: "Could not save this change. Try again.", bad: true }]);
    assert.deepEqual(r.shownHidden(), ["hierarchy"]);
  });

  await test("settings page: Saved is said once, after the last save and the redraw, never earlier", async () => {
    const r = rig();
    await r.toggle("user-access", false, 5);
    await r.toggle("hierarchy", false, 5);
    await r.showAll(5);
    await r.toggle("flow-usage", false, 5);
    assert.deepEqual(r.says, [], "nothing is said while saves are still running");
    await r.done();
    assert.equal(r.says.length, 1);
    const sets = r.log.filter((x) => x === "set-done").length;
    assert.equal(sets, 4);
    const lastSet = r.log.lastIndexOf("set-done");
    assert.ok(r.log.indexOf("say") > lastSet, "Saved comes after the last save");
    assert.ok(r.log.indexOf("draw") > lastSet && r.log.indexOf("draw") < r.log.indexOf("say"), "the redraw comes before Saved");
    assert.equal(r.log.filter((x) => x === "draw").length, 1, "one redraw for the burst");
  });

  await test("settings page: outside the extension the status says the change is not kept", async () => {
    const store = createSettingsStore(TOOLS, null);
    const says = [];
    const page = createSettingsPage(store, { draw() {}, say: (t) => says.push(t) });
    await page.toggle("hierarchy", false);
    assert.equal(says.length, 1);
    assert.ok(says[0].includes("not kept") && !says[0].startsWith("Saved"));
  });

  await test("settings page: settings-logic.js has no DOM, no storage of its own and no imports", () => {
    const js = read("settings-logic.js").replace(/\/\/.*$/gm, "");
    assert.ok(!/document|window|chrome|import\s/.test(js));
  });

  await test("settings store: with no chrome.storage, all tools show and changes live in memory only", async () => {
    const keep = globalThis.chrome;
    delete globalThis.chrome;
    try {
      const store = createSettingsStore(TOOLS); // looks for the browser's storage, finds none
      assert.equal(store.persistent, false);
      assert.deepEqual(await store.getHidden(), []);
      await store.setToolOn("hierarchy", false);
      assert.deepEqual(await store.getHidden(), ["hierarchy"]);
      assert.deepEqual(await createSettingsStore(TOOLS, null).getHidden(), [], "another store does not see it");
      await store.showAll();
      assert.deepEqual(await store.getHidden(), []);
      globalThis.chrome = { storage: {} }; // an extension context with no local area
      assert.equal(createSettingsStore(TOOLS).persistent, false);
    } finally {
      if (keep === undefined) delete globalThis.chrome; else globalThis.chrome = keep;
    }
  });

  await test("settings store: uses chrome.storage.local when it is there", async () => {
    const keep = globalThis.chrome;
    const st = fakeStorage();
    globalThis.chrome = { storage: { local: st, sync: { get() { throw new Error("sync is never used"); }, set() { throw new Error("sync is never used"); } } } };
    try {
      const store = createSettingsStore(TOOLS);
      assert.equal(store.persistent, true);
      await store.setToolOn("page-details", false);
      assert.deepEqual(st.data, { hiddenTools: ["page-details"] });
    } finally {
      if (keep === undefined) delete globalThis.chrome; else globalThis.chrome = keep;
    }
  });

  await test("settings guard: shared/menu-settings.js is the only file that uses browser storage", () => {
    const users = [];
    for (const f of walkJs(ext())) {
      const text = read(f);
      if (/chrome\s*\??\.\s*storage|localStorage|sessionStorage|indexedDB/.test(text)) users.push(f);
    }
    assert.deepEqual(users, ["shared/menu-settings.js"]);
    const store = read("shared/menu-settings.js");
    assert.ok(!/localStorage|sessionStorage|indexedDB|storage\.session|storage\.managed/.test(store), "only the local area");
    assert.ok(/storage\?*\.local/.test(store), "uses the local area");
    for (const f of walkJs(ext())) assert.ok(!/storage\s*\??\.\s*sync/.test(read(f)), `${f} uses the sync area`);
    for (const f of ["settings.html", "manifest.json"]) assert.ok(!/storage\s*\??\.\s*sync/.test(read(f)), `${f} uses the sync area`);
  });

  await test("settings guard: the settings page and menu never use innerHTML or tools/ imports, and the store has no session id", () => {
    for (const f of ["settings.js", "settings-logic.js", "settings.html", "menu.js", "shared/menu-settings.js", "shared/tool-list.js"]) {
      const text = read(f);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "document.write"]) assert.ok(!text.includes(bad), `${f} uses ${bad}`);
      assert.ok(!/from\s*["'][^"']*tools\//.test(text), `${f} imports from tools/`);
    }
    assert.ok(!/cookie|\bsid\b|sessionId|host/i.test(read("shared/menu-settings.js").replace(/\/\/.*$/gm, "")), "the store never touches session or host");
    assert.ok(read("settings.html").includes('href="shared/pack.css"'));
  });

  await test("settings: the manifest has the options page, the storage permission and version 0.8.0 or later", () => {
    const manifest = JSON.parse(read("manifest.json"));
    assert.ok(manifest.permissions.includes("storage"));
    assert.equal(manifest.options_ui.page, "settings.html");
    assert.equal(manifest.options_ui.open_in_tab, true);
    assert.ok(statSync(ext(manifest.options_ui.page)).isFile());
    const [maj, min] = manifest.version.split(".").map(Number);
    assert.ok(maj > 0 || min >= 8, manifest.version);
  });

  await test("settings: the menu waits for the setting, filters the list and links to Settings", () => {
    const js = read("menu.js");
    const html = read("menu.html");
    assert.ok(js.includes('from "./shared/tool-list.js"') && js.includes("menuSections"));
    assert.ok(js.indexOf("await createSettingsStore") < js.indexOf("render();"), "settings are read before any button is drawn");
    assert.ok(js.includes("menuSections(TOOLS, settings.hidden, settings.order, settings.showDeveloper)"), "the developer switch decides");
    assert.ok(html.includes('<details id="dev-details" hidden>') && html.includes('id="dev-summary"'), "the developer list is drawn only when a developer tool shows");
    assert.ok(js.includes("chrome.runtime.openOptionsPage()") && js.includes('getURL("settings.html")'));
    assert.ok(js.includes("All tools are hidden"));
    assert.ok(/<button type="button" class="link" id="settings">Choose which tools show<\/button>/.test(html));
    assert.ok(!/href="settings.html"/.test(html), "Settings is no longer a link in the footer");
  });

  await test("settings: the page has one labelled checkbox per tool, a Show all button and the note", () => {
    const html = read("settings.html");
    const js = read("settings.js");
    assert.ok(html.includes("<h1>Settings</h1>") && html.includes("Choose which tools show in the Salesforce Capability Pack menu, and in what order."));
    assert.ok(html.includes("Show all tools") && html.includes("changes nothing in Salesforce"));
    assert.ok(js.includes('createElement("label")') && js.includes('box.type = "checkbox"'));
    assert.ok(read("settings-logic.js").includes('"Saved"') && read("settings-logic.js").includes("not kept"));
    assert.ok(js.includes("createSettingsPage") && js.includes("page.toggle") && js.includes("page.showAll"));
    assert.ok(!/store\.(setToolOn|showAll|setHidden|moveTool|placeTool|resetOrder|setShowDeveloper)/.test(js), "the page goes through settings-logic.js");
    assert.ok(js.includes("TOOLS") && js.includes("tool.title") && js.includes("tool.description"));
  });

  // ---- the order of the tools (issue 107) ----
  const names = (tools) => tools.map((t) => t.id);
  const DEFAULT = IDS;

  await test("order: the default order is the tool list, main tools in their sections first and the developer tools last", () => {
    assert.deepEqual(MAIN.slice(0, 7), ["record-access", "who-grants", "field-visibility", "who-has", "user-access", "compare-groups", "login-check"], "the first section");
    assert.deepEqual(MAIN.slice(-3), ["hierarchy", "territory-check", "eac"], "the last section ends with the territory tree, the territory check and Einstein Activity Capture");
    assert.deepEqual(names(TOOLS), DEFAULT);
    assert.deepEqual(cleanOrder(undefined, TOOLS), DEFAULT);
    assert.deepEqual(names(visibleTools(TOOLS, [])), MAIN, "no order given: the default");
  });

  await test("order: cleaning a saved order drops unknown ids and repeats and puts missing tools last", () => {
    assert.deepEqual(cleanOrder(["who-grants", "ghost", "who-grants", 4, null, "compare-groups"], TOOLS),
      ["who-grants", "compare-groups", ...DEFAULT.filter((id) => id !== "who-grants" && id !== "compare-groups")]);
    // a tool added in a later version (here: the saved order is from an older list) goes at the end, in default order
    const older = ["hierarchy", "compare-groups", "user-access"];
    assert.deepEqual(cleanOrder(older, TOOLS), ["hierarchy", "compare-groups", "user-access", ...without(DEFAULT, ...older)]);
    for (const junk of [undefined, null, "who-grants", 7, { a: 1 }, true]) assert.deepEqual(cleanOrder(junk, TOOLS), DEFAULT);
    assert.deepEqual(cleanOrder([], TOOLS), DEFAULT);
    const all = cleanOrder([...DEFAULT].reverse(), TOOLS);
    assert.equal(new Set(all).size, IDS.length);
    assert.equal(orderedTools(TOOLS, [...DEFAULT].reverse())[0], TOOLS.at(-1), "entries are the tool list's own objects");
  });

  await test("order: visible tools come in the saved order with the hidden ones removed", () => {
    const order = ["error-tracer", "audit-trail", "compare-groups"];
    assert.deepEqual(names(visibleTools(TOOLS, ["audit-trail", "ghost"], order)),
      ["error-tracer", "compare-groups", ...without(MAIN, "error-tracer", "audit-trail", "compare-groups")]);
    assert.deepEqual(names(visibleTools(TOOLS, DEFAULT, order)), []);
    assert.deepEqual(names(visibleTools(TOOLS, [], "junk")), MAIN);
  });

  await test("order: moveInOrder puts a tool at a place, and moving past the ends keeps it at the end", () => {
    assert.deepEqual(moveInOrder(["a", "b", "c"], "c", 0), ["c", "a", "b"]);
    assert.deepEqual(moveInOrder(["a", "b", "c"], "a", 2), ["b", "c", "a"]);
    assert.deepEqual(moveInOrder(["a", "b", "c"], "a", 99), ["b", "c", "a"]);
    assert.deepEqual(moveInOrder(["a", "b", "c"], "b", -5), ["b", "a", "c"]);
    assert.deepEqual(moveInOrder(["a", "b", "c"], "zz", 1), ["a", "b", "c"]);
  });

  await test("order store: no saved order reads as the default; only toolOrder is written, in the local area", async () => {
    assert.equal(ORDER_KEY, "toolOrder");
    const st = fakeStorage({ other: "x" });
    const store = createSettingsStore(TOOLS, st);
    assert.deepEqual(await store.getOrder(), DEFAULT);
    assert.deepEqual((await store.getState()), { hidden: [], order: DEFAULT, showDeveloper: false });
    await store.moveTool("eac", -1);
    assert.deepEqual(st.data.toolOrder.filter((id) => MAIN.includes(id)).slice(-4), ["audit-trail", "hierarchy", "eac", "territory-check"]);
    for (const call of st.calls.set) assert.deepEqual(Object.keys(call), ["toolOrder"]);
    assert.deepEqual(Object.keys(st.data).sort(), ["other", "toolOrder"], "nothing else is stored");
    assert.equal(st.data.other, "x");
  });

  await test("order store: a stored order with junk is cleaned on read", async () => {
    const st = fakeStorage({ [ORDER_KEY]: ["audit-trail", "ghost", "audit-trail", "hierarchy"], [HIDDEN_KEY]: ["ghost", "flow-usage"] });
    const store = createSettingsStore(TOOLS, st);
    const state = await store.getState();
    assert.deepEqual(state.order, ["audit-trail", "hierarchy", ...without(DEFAULT, "audit-trail", "hierarchy")]);
    assert.deepEqual(state.hidden, ["flow-usage"]);
    for (const junk of ["x", 5, { a: 1 }, null]) {
      assert.deepEqual(await createSettingsStore(TOOLS, fakeStorage({ [ORDER_KEY]: junk })).getOrder(), DEFAULT);
    }
  });

  await test("order store: move up and down, and nothing is saved at the edges", async () => {
    const st = fakeStorage();
    const store = createSettingsStore(TOOLS, st);
    const [A, B, C] = MAIN;
    await store.moveTool(B, -1);
    assert.deepEqual(st.data.toolOrder.slice(0, 3), [B, A, C]);
    await store.moveTool(B, -1); // already first
    await store.moveTool(MAIN.at(-1), 1); // already last
    await store.moveTool("ghost", 1); // unknown
    assert.equal(st.calls.set.length, 1, "moves past an end store nothing");
    await store.moveTool(B, 1);
    assert.deepEqual(st.data.toolOrder, DEFAULT);
    await store.moveTool(A, 1);
    await store.moveTool(A, 1);
    assert.deepEqual(st.data.toolOrder.slice(0, 3), [B, C, A]);
  });

  await test("order store: placeTool puts a tool at a place (dragging); the same place stores nothing", async () => {
    const st = fakeStorage();
    const store = createSettingsStore(TOOLS, st);
    await store.placeTool("audit-trail", 0);
    assert.deepEqual(st.data.toolOrder.slice(0, 2), ["audit-trail", MAIN[0]]);
    const n = st.calls.set.length;
    await store.placeTool("audit-trail", 0);
    assert.equal(st.calls.set.length, n);
    await store.placeTool("compare-groups", 99);
    assert.equal(st.data.toolOrder.filter((id) => MAIN.includes(id)).at(-1), "compare-groups"); // the end of its own group
  });

  await test("order store: the three most used to the top, one rarely used to the bottom, then back to the default", async () => {
    const st = fakeStorage();
    const store = createSettingsStore(TOOLS, st);
    await store.placeTool("audit-trail", 0);
    await store.placeTool("who-grants", 1);
    await store.placeTool("record-access", 2);
    await store.placeTool("hierarchy", 99);
    const state = await store.getState();
    assert.deepEqual(state.order.slice(0, 3), ["audit-trail", "who-grants", "record-access"]);
    assert.equal(state.order.filter((id) => MAIN.includes(id)).at(-1), "hierarchy"); // the end of its own group
    assert.deepEqual(names(visibleTools(TOOLS, state.hidden, state.order)).slice(0, 3), ["audit-trail", "who-grants", "record-access"]);
    await store.setToolOn("compare-groups", false);
    await store.resetOrder();
    const back = await store.getState();
    assert.deepEqual(back.order, DEFAULT);
    assert.deepEqual(back.hidden, ["compare-groups"], "putting the order back does not change which tools are on");
    assert.deepEqual(names(visibleTools(TOOLS, back.hidden, back.order)), without(MAIN, "compare-groups"));
  });

  await test("order store: Show all tools does not change the order, and a move does not change the hidden list", async () => {
    const st = fakeStorage({ [HIDDEN_KEY]: ["hierarchy"], [ORDER_KEY]: ["case-routing"] });
    const store = createSettingsStore(TOOLS, st);
    await store.showAll();
    assert.equal(st.data.toolOrder[0], "case-routing");
    await store.moveTool("case-routing", 1);
    assert.deepEqual(st.data.hiddenTools, [], "unchanged since Show all tools");
    assert.equal(st.data.toolOrder[1], "case-routing");
  });

  await test("order store: a failed read never overwrites the stored order; the next try works", async () => {
    const stored = ["audit-trail", "who-grants"];
    const st = flakyGet({ [ORDER_KEY]: stored }, [1, 2]);
    const store = createSettingsStore(TOOLS, st);
    await assert.rejects(() => store.moveTool("who-grants", -1));
    await assert.rejects(() => store.placeTool("who-grants", 0));
    assert.deepEqual(st.data[ORDER_KEY], stored, "nothing was written");
    await store.moveTool("who-grants", -1);
    assert.deepEqual(st.data[ORDER_KEY].slice(0, 2), ["who-grants", "audit-trail"]);
    // the getters never throw: they give the last order read, or the default
    const first = createSettingsStore(TOOLS, flakyGet({ [ORDER_KEY]: stored }, [1]));
    assert.deepEqual(await first.getOrder(), DEFAULT);
    const later = createSettingsStore(TOOLS, flakyGet({ [ORDER_KEY]: stored }, [2]));
    const good = await later.getOrder();
    assert.equal(good[0], "audit-trail");
    assert.deepEqual(await later.getOrder(), good, "the read fails; the last good order comes back");
  });

  await test("order store: a failed save throws and leaves the stored order as it was", async () => {
    const st = fakeStorage({ [ORDER_KEY]: ["audit-trail"] }, { failSet: true });
    const store = createSettingsStore(TOOLS, st);
    await assert.rejects(() => store.moveTool("who-grants", -1));
    await assert.rejects(() => store.resetOrder());
    assert.equal(st.data[ORDER_KEY][0], "audit-trail");
    assert.equal((await store.getOrder())[0], "audit-trail");
  });

  await test("order store: quick moves started together each build on the one before", async () => {
    const st = slowStorage();
    const store = createSettingsStore(TOOLS, st);
    await Promise.all([
      store.moveTool("error-tracer", -1),
      store.moveTool("error-tracer", -1),
      store.moveTool("error-tracer", -1),
      store.placeTool("compare-groups", 99),
    ]);
    let expected = [...DEFAULT];
    for (let i = 0; i < 3; i++) expected = moveInGroup(expected, TOOLS, "error-tracer", -1);
    expected = placeInGroup(expected, TOOLS, "compare-groups", 99);
    assert.deepEqual(st.data[ORDER_KEY], expected);
  });

  await test("order store: with no chrome.storage the order lives in memory only", async () => {
    const store = createSettingsStore(TOOLS, null);
    assert.deepEqual(await store.getOrder(), DEFAULT);
    await store.moveTool(MAIN[1], -1);
    assert.equal((await store.getOrder())[0], MAIN[1]);
    assert.deepEqual(await createSettingsStore(TOOLS, null).getOrder(), DEFAULT, "another store does not see it");
    await store.resetOrder();
    assert.deepEqual(await store.getOrder(), DEFAULT);
  });

  await test("order store: uses chrome.storage.local for the order and never the sync area", async () => {
    const keep = globalThis.chrome;
    const st = fakeStorage();
    globalThis.chrome = { storage: { local: st, sync: { get() { throw new Error("sync is never used"); }, set() { throw new Error("sync is never used"); } } } };
    try {
      const store = createSettingsStore(TOOLS);
      await store.moveTool("page-details", -1);
      assert.deepEqual(Object.keys(st.data), ["toolOrder"]);
    } finally {
      if (keep === undefined) delete globalThis.chrome; else globalThis.chrome = keep;
    }
  });

  // The page's rules for moves, run for real over the real store (the rig reads like the page does).
  function orderRig({ failSetOn = [], initial = {} } = {}) {
    const r = rig({ failSetOn, initial });
    r.orders = [];
    const store = createSettingsStore(TOOLS, r.st);
    const says = [], draws = [];
    const page = createSettingsPage(store, {
      draw(hidden, order) { draws.push({ hidden: [...hidden], order: [...order] }); },
      say(text, bad) { says.push({ text, bad: !!bad }); },
    });
    const pending = [];
    const pause = (ms) => new Promise((res) => setTimeout(res, ms));
    return {
      st: r.st, says, draws, page,
      async act(fn, wait = 3) { pending.push(fn(page)); await pause(wait); },
      done: async () => { await Promise.all(pending); await pause(80); },
    };
  }

  await test("order page: a burst of moves says Saved once, after the last save, and redraws from what is stored", async () => {
    const r = orderRig();
    await r.act((p) => p.move("user-access", -1), 5);
    await r.act((p) => p.move("error-tracer", -1), 5);
    await r.act((p) => p.place("audit-trail", 0), 5);
    assert.deepEqual(r.says, [], "nothing is said while saves are running");
    await r.done();
    assert.deepEqual(r.says, [{ text: "Saved", bad: false }]);
    assert.equal(r.draws.length, 1);
    assert.deepEqual(r.draws[0].order, r.st.data[ORDER_KEY]);
    assert.equal(r.draws[0].order[0], "audit-trail");
    assert.deepEqual(r.draws[0].hidden, []);
  });

  await test("order page: Put tools back in the default order saves at once, says Saved and keeps the hidden tools hidden", async () => {
    const r = orderRig({ initial: { [HIDDEN_KEY]: ["hierarchy"], [ORDER_KEY]: ["error-tracer", "page-details"] } });
    await r.act((p) => p.resetOrder());
    await r.done();
    assert.deepEqual(r.st.data[ORDER_KEY], DEFAULT);
    assert.deepEqual(r.st.data[HIDDEN_KEY], ["hierarchy"]);
    assert.deepEqual(r.draws.at(-1), { hidden: ["hierarchy"], order: DEFAULT });
    assert.deepEqual(r.says, [{ text: "Saved", bad: false }]);
  });

  await test("order page: a failed save redraws the stored order and says the plain error; the next burst starts clean", async () => {
    const r = orderRig({ failSetOn: [2], initial: { [ORDER_KEY]: ["audit-trail"] } });
    await r.act((p) => p.move("who-grants", -1));
    await r.act((p) => p.move("case-routing", -1)); // this save fails
    await r.act((p) => p.move("page-details", -1));
    await r.done();
    assert.deepEqual(r.draws.at(-1).order, r.st.data[ORDER_KEY], "the rows match what is stored");
    assert.deepEqual(r.says, [{ text: "Could not save this change. Try again.", bad: true }]);
    await r.act((p) => p.move("page-details", -1));
    await r.done();
    assert.deepEqual(r.says.at(-1), { text: "Saved", bad: false });
    assert.equal(r.says.length, 2);
  });

  await test("order page: a failed read during a move says the error, writes nothing and draws the last good order", async () => {
    const st = flakyGet({ [ORDER_KEY]: ["audit-trail"] }, [2, 3]);
    const store = createSettingsStore(TOOLS, st);
    const draws = [], says = [];
    const page = createSettingsPage(store, { draw: (h, o) => draws.push([...o]), say: (t, bad) => says.push({ text: t, bad: !!bad }) });
    await page.load(); // read 1 works
    await page.move("who-grants", -1); // the move's read and the redraw's read fail
    assert.deepEqual(st.data[ORDER_KEY], ["audit-trail"]);
    assert.equal(draws.at(-1)[0], "audit-trail");
    assert.deepEqual(says, [{ text: "Could not save this change. Try again.", bad: true }]);
  });

  await test("order page: outside the extension a move says it is not kept", async () => {
    const page = createSettingsPage(createSettingsStore(TOOLS, null), { draw() {}, say: (t) => says.push(t) });
    const says = [];
    await page.move("user-access", -1);
    assert.equal(says.length, 1);
    assert.ok(says[0].includes("not kept"));
  });

  await test("order: the menu reads both settings before drawing, and Settings has Move buttons, drag and the reset button", () => {
    const menu = read("menu.js");
    assert.ok(/await createSettingsStore\(TOOLS\)\.getState\(\)/.test(menu));
    assert.ok(menu.indexOf("getState()") < menu.indexOf("render();"));
    assert.ok(menu.includes("menuSections(TOOLS, settings.hidden, settings.order, settings.showDeveloper)"));
    const js = read("settings.js"), html = read("settings.html");
    assert.ok(js.includes("`Move ${tool.title} ${dir}`"), "each arrow has a plain accessible name");
    assert.ok(js.includes("draggable = true") && js.includes('"dragstart"') && js.includes('"drop"'));
    assert.ok(js.includes("page.move(") && js.includes("page.place(") && js.includes("page.resetOrder()"));
    assert.ok(html.includes('id="reset-order"') && html.includes("Put tools back in the default order"));
    assert.ok(html.indexOf('id="show-all"') < html.indexOf('id="reset-order"'));
  });

  // ---- the Developer tools group (issue 130). Made-up lists: no developer tool exists yet. ----
  const T = (id, group) => ({ id, page: `tools/${id}/${id}.html`, title: `Tool ${id}`, description: `About ${id}`, ...(group ? { group } : {}) });
  const FAKE = [T("a"), T("b"), T("c"), T("x", "developer"), T("y", "developer"), T("z", "developer")];
  const fids = (tools) => tools.map((t) => t.id);

  await test("developer tools: visibleTools leaves them out unless the switch is exactly true; hiding still applies on top", () => {
    assert.deepEqual(fids(visibleTools(FAKE, [])), ["a", "b", "c"], "no argument = off");
    for (const off of [false, undefined, null, "true", 1, {}]) assert.deepEqual(fids(visibleTools(FAKE, [], null, off)), ["a", "b", "c"], String(off));
    assert.deepEqual(fids(visibleTools(FAKE, [], null, true)), ["a", "b", "c", "x", "y", "z"]);
    assert.deepEqual(fids(visibleTools(FAKE, ["b", "y"], null, true)), ["a", "c", "x", "z"]);
    assert.deepEqual(fids(visibleTools(FAKE, ["a", "b", "c"], null, false)), [], "everything hidden, developer off");
    assert.deepEqual(fids(visibleTools(FAKE, ["a", "b", "c"], null, true)), ["x", "y", "z"], "only developer tools remain");
  });

  await test("developer tools: the menu plan has a heading only when a developer tool shows, and 'none' only when nothing shows", () => {
    const m = (hidden, dev, order) => menuSections(FAKE, hidden, order, dev);
    assert.deepEqual([fids(m([], false).main), fids(m([], false).developer), m([], false).showDeveloperHeading], [["a", "b", "c"], [], false]);
    assert.deepEqual([fids(m([], true).main), fids(m([], true).developer), m([], true).showDeveloperHeading], [["a", "b", "c"], ["x", "y", "z"], true]);
    assert.equal(m(["x", "y", "z"], true).showDeveloperHeading, false, "every developer tool hidden one by one: no heading");
    assert.equal(m(["a", "b", "c"], false).none, true, "All tools are hidden, developer off");
    const only = m(["a", "b", "c"], true);
    assert.deepEqual([only.none, fids(only.main), fids(only.developer)], [false, [], ["x", "y", "z"]], "only developer tools remain: not 'All tools are hidden'");
    assert.equal(m(["a", "b", "c", "x", "y", "z"], true).none, true);
    assert.equal(menuSections(TOOLS, [], null).developer.length, 0, "the real list: nothing in the developer part");
    assert.deepEqual(fids(menuSections(TOOLS, [], null).main), MAIN);
  });

  await test("developer tools: the Settings plan draws the section only if the list has a developer tool, and the rows only while on", () => {
    const p1 = settingsSections(FAKE, null, false);
    assert.deepEqual([p1.hasDeveloperSection, p1.listDeveloper, p1.main, p1.developer], [true, false, ["a", "b", "c"], ["x", "y", "z"]]);
    assert.equal(settingsSections(FAKE, null, true).listDeveloper, true);
    assert.equal(settingsSections(FAKE, null, "true").listDeveloper, false, "only exactly true");
    const none = settingsSections(FAKE.slice(0, 3), null, true);
    assert.deepEqual([none.hasDeveloperSection, none.listDeveloper, none.developer], [false, false, []], "no developer tool: no section at all");
    const real = settingsSections(TOOLS, null, true);
    assert.equal(real.hasDeveloperSection, TOOLS.some(isDeveloper));
    assert.deepEqual(settingsSections(FAKE, ["z", "x", "c"], true).developer, ["z", "x", "y"], "rows follow the saved order inside each group");
  });

  await test("developer tools: the switch is stored as a strict boolean in its own key, in the local area", async () => {
    assert.equal(SHOW_DEV_KEY, "showDeveloperTools");
    const st = fakeStorage({ other: "x" });
    const store = createSettingsStore(FAKE, st);
    assert.equal(await store.getShowDeveloper(), false);
    assert.deepEqual(await store.getState(), { hidden: [], order: ["a", "b", "c", "x", "y", "z"], showDeveloper: false });
    assert.equal(await store.setShowDeveloper(true), true);
    assert.deepEqual(st.data, { other: "x", showDeveloperTools: true });
    assert.equal((await store.getState()).showDeveloper, true);
    await store.setShowDeveloper(false);
    assert.equal(st.data.showDeveloperTools, false);
    for (const call of st.calls.set) assert.deepEqual(Object.keys(call), ["showDeveloperTools"], "writes only its own key");
    for (const bad of ["true", 1, null, undefined, {}, []]) await assert.rejects(() => store.setShowDeveloper(bad), TypeError);
    assert.equal(st.data.showDeveloperTools, false, "a bad value changes nothing");
  });

  await test("developer tools: missing, not exactly true, or unreadable storage means off; other tools still show", async () => {
    for (const junk of [undefined, "true", 1, "yes", null, ["true"], { a: 1 }, false]) {
      const initial = junk === undefined ? {} : { [SHOW_DEV_KEY]: junk };
      const state = await createSettingsStore(FAKE, fakeStorage(initial)).getState();
      assert.equal(state.showDeveloper, false, String(JSON.stringify(junk)));
      assert.deepEqual(fids(visibleTools(FAKE, state.hidden, state.order, state.showDeveloper)), ["a", "b", "c"]);
    }
    const bad = createSettingsStore(FAKE, fakeStorage({ [SHOW_DEV_KEY]: true, [HIDDEN_KEY]: ["b"] }, { failGet: true }));
    const state = await bad.getState();
    assert.deepEqual(state, { hidden: [], order: ["a", "b", "c", "x", "y", "z"], showDeveloper: false }, "a failed read: other tools on, developer off");
    assert.deepEqual(fids(visibleTools(FAKE, state.hidden, state.order, state.showDeveloper)), ["a", "b", "c"]);
    assert.equal(await bad.getShowDeveloper(), false);
    // the last good read is kept for a later failed one (like the other values)
    const st = flakyGet({ [SHOW_DEV_KEY]: true }, [2]);
    const store = createSettingsStore(FAKE, st);
    assert.equal((await store.getState()).showDeveloper, true);
    assert.equal((await store.getState()).showDeveloper, true, "the read fails; the last good value comes back");
  });

  await test("developer tools: a failed save throws and changes nothing; saves queue in click order", async () => {
    const st = fakeStorage({ [SHOW_DEV_KEY]: true }, { failSet: true });
    const store = createSettingsStore(FAKE, st);
    await assert.rejects(() => store.setShowDeveloper(false));
    assert.equal(st.data.showDeveloperTools, true);
    assert.equal(await store.getShowDeveloper(), true, "the stored value stays as it was");
    const slow = slowStorage();
    const q = createSettingsStore(FAKE, slow);
    await Promise.all([q.setShowDeveloper(true), q.setToolOn("a", false), q.setShowDeveloper(false), q.setShowDeveloper(true)]);
    assert.deepEqual([slow.data.showDeveloperTools, slow.data[HIDDEN_KEY]], [true, ["a"]]);
  });

  await test("developer tools: after an update (only hiddenTools and toolOrder saved) the menu is the same and no developer tool shows", async () => {
    const saved = { [HIDDEN_KEY]: ["b"], [ORDER_KEY]: ["c", "a", "b"] }; // saved before groups existed, from a list with no developer tools
    const st = fakeStorage(saved);
    const state = await createSettingsStore(FAKE, st).getState();
    assert.equal(state.showDeveloper, false);
    assert.deepEqual(fids(visibleTools(FAKE, state.hidden, state.order, state.showDeveloper)), ["c", "a"], "same menu as before");
    assert.deepEqual(fids(visibleTools(FAKE.slice(0, 3), state.hidden, state.order)), ["c", "a"], "and the same as the old list alone");
    assert.equal(st.calls.set.length, 0, "reading changes nothing in storage");
    // real list: a saved order and hidden list give exactly the same visible tools as before groups
    const realState = await createSettingsStore(TOOLS, fakeStorage({ [HIDDEN_KEY]: ["hierarchy"], [ORDER_KEY]: ["error-tracer", "audit-trail"] })).getState();
    assert.deepEqual(names(visibleTools(TOOLS, realState.hidden, realState.order, realState.showDeveloper)), ["error-tracer", "audit-trail", ...without(MAIN, "error-tracer", "audit-trail", "hierarchy")]);
  });

  await test("developer tools: moves, places and arrows act inside a tool's own group; saved orders stay as they are", () => {
    const order = ["a", "x", "b", "y", "c", "z"]; // a saved order that mixes the groups
    assert.deepEqual(moveInGroup(order, FAKE, "b", -1), ["b", "x", "a", "y", "c", "z"], "b swaps with a, skipping the developer tool between");
    assert.deepEqual(moveInGroup(order, FAKE, "y", 1), ["a", "x", "b", "z", "c", "y"]);
    assert.deepEqual(moveInGroup(order, FAKE, "a", -1), order, "first of its group: nothing");
    assert.deepEqual(moveInGroup(order, FAKE, "c", 1), order, "last main tool: nothing, the developer group is not entered");
    assert.deepEqual(moveInGroup(order, FAKE, "x", -1), order);
    assert.deepEqual(moveInGroup(order, FAKE, "ghost", 1), order);
    assert.deepEqual(placeInGroup(order, FAKE, "c", 0), ["c", "x", "a", "y", "b", "z"]);
    assert.deepEqual(placeInGroup(order, FAKE, "x", 99), ["a", "y", "b", "z", "c", "x"]);
    assert.deepEqual(placeInGroup(order, FAKE, "a", 0), order);
    // an order that does not mix is unchanged outside the moved group
    assert.deepEqual(moveInGroup(["a", "b", "c", "x", "y", "z"], FAKE, "z", -1), ["a", "b", "c", "x", "z", "y"]);
    // arrows
    const edges = (id) => Object.values(groupEdges(order, FAKE, id));
    assert.deepEqual([edges("a"), edges("b"), edges("c")], [[true, false], [false, false], [false, true]]);
    assert.deepEqual([edges("x"), edges("y"), edges("z")], [[true, false], [false, false], [false, true]]);
    assert.deepEqual(edges("ghost"), [true, true]);
    assert.deepEqual(Object.values(groupEdges(["a"], [T("a")], "a")), [true, true], "a lone tool has both arrows off");
    // dragging: same group gives a place in the group, across groups gives nothing
    assert.equal(dropIndexInGroup(order, FAKE, "a", "c", true), 2);
    assert.equal(dropIndexInGroup(order, FAKE, "c", "a", false), 0);
    assert.equal(dropIndexInGroup(order, FAKE, "b", "b", false), 1);
    assert.equal(dropIndexInGroup(order, FAKE, "a", "x", false), null, "dropping a main tool on a developer row does nothing");
    assert.equal(dropIndexInGroup(order, FAKE, "y", "b", true), null);
    assert.equal(dropIndexInGroup(order, FAKE, "ghost", "b", true), null);
  });

  await test("developer tools: the store's moves stay in the group; Show all tools leaves the switch; reset covers both groups", async () => {
    const st = fakeStorage({ [ORDER_KEY]: ["a", "x", "b", "y", "c", "z"], [HIDDEN_KEY]: ["b", "y"], [SHOW_DEV_KEY]: true });
    const store = createSettingsStore(FAKE, st);
    await store.moveTool("c", 1); // already last of the main group
    await store.moveTool("x", -1); // already first of the developer group
    assert.equal(st.calls.set.length, 0, "moves past a group edge store nothing");
    await store.moveTool("c", -1);
    assert.deepEqual(st.data[ORDER_KEY], ["a", "x", "c", "y", "b", "z"]);
    await store.placeTool("z", 0);
    assert.deepEqual(st.data[ORDER_KEY], ["a", "z", "c", "x", "b", "y"]);
    await store.showAll();
    assert.deepEqual([st.data[HIDDEN_KEY], st.data[SHOW_DEV_KEY]], [[], true], "Show all tools un-hides but leaves the switch on");
    await store.setShowDeveloper(false);
    await store.showAll();
    assert.equal(st.data[SHOW_DEV_KEY], false, "and never turns it on");
    await store.resetOrder();
    assert.deepEqual((await store.getState()).order, ["a", "b", "c", "x", "y", "z"], "both groups back in the default order");
    assert.equal(st.data[SHOW_DEV_KEY], false);
  });

  await test("developer tools: the settings page rule works with the switch (Saved only after the last save, redraw from storage)", async () => {
    const raw = slowStorage({ [HIDDEN_KEY]: [] });
    const store = createSettingsStore(FAKE, raw);
    const draws = [], says = [];
    const page = createSettingsPage(store, { draw: (h, o, dev) => draws.push({ h: [...h], o: [...o], dev }), say: (text, bad) => says.push({ text, bad: !!bad }) });
    await page.load();
    assert.deepEqual(draws.at(-1), { h: [], o: ["a", "b", "c", "x", "y", "z"], dev: false });
    const first = page.setShowDeveloper(true);
    const second = page.toggle("x", false);
    await new Promise((r) => setTimeout(r, 3));
    assert.deepEqual(says, [], "nothing is said while saves run");
    await Promise.all([first, second]);
    assert.deepEqual(draws.at(-1), { h: ["x"], o: ["a", "b", "c", "x", "y", "z"], dev: true });
    assert.deepEqual(says, [{ text: "Saved", bad: false }]);
    // a failed switch save: the redraw shows what is stored and the plain error is said
    const failing = slowStorage({}, { failSetOn: [1] });
    const store2 = createSettingsStore(FAKE, failing);
    const draws2 = [], says2 = [];
    const page2 = createSettingsPage(store2, { draw: (h, o, dev) => draws2.push(dev), say: (text, bad) => says2.push({ text, bad: !!bad }) });
    await page2.setShowDeveloper(true);
    assert.deepEqual(draws2, [false]);
    assert.deepEqual(says2, [{ text: "Could not save this change. Try again.", bad: true }]);
  });

  await test("developer tools: with no developer tool in the list the section is not drawn, and the store still works", async () => {
    const plain = FAKE.slice(0, 3);
    const plan = settingsSections(plain, null, true);
    assert.deepEqual([plan.hasDeveloperSection, plan.listDeveloper], [false, false]);
    assert.deepEqual(fids(menuSections(plain, [], null, true).main), ["a", "b", "c"]);
    assert.equal(menuSections(plain, [], null, true).showDeveloperHeading, false);
    const store = createSettingsStore(plain, fakeStorage());
    await store.moveTool("c", -1);
    assert.deepEqual((await store.getState()).order, ["a", "c", "b"]);
  });

  await test("developer tools: the pages are wired to the pure plans (section hidden by default, heading in the menu, own switch, group-limited drag)", () => {
    for (const f of ["settings.js", "menu.js", "settings-logic.js", "shared/menu-settings.js"]) execFileSync(process.execPath, ["--check", ext(f)], { stdio: "pipe" }); // they parse
    const html = read("settings.html"), js = read("settings.js"), menu = read("menu.js"), menuHtml = read("menu.html");
    assert.ok(/<section id="dev-section" hidden>/.test(html), "not drawn until settings.js finds a developer tool");
    assert.ok(html.includes(">Developer tools</h2>") && html.includes("Show developer tools in the menu"));
    assert.ok(html.includes("Extra tools for people who write queries or code. They are off until you turn this on."));
    assert.ok(/id="dev-tools"[^>]*hidden/.test(html), "the developer rows are hidden until the switch is on");
    assert.ok(js.includes("settingsSections(") && js.includes("page.setShowDeveloper(") && js.includes("dropIndexInGroup(") && js.includes("groupEdges("));
    assert.ok(js.includes("devSection.hidden = !plan.hasDeveloperSection") && js.includes("lists.developer.hidden = !plan.listDeveloper"));
    assert.ok(menu.includes("sections.showDeveloperHeading") && menu.includes("sections.none"));
    assert.ok(/<details id="dev-details" hidden>/.test(menuHtml) && /id="menu-dev"/.test(menuHtml));
    assert.ok(read("shared/tool-list.js").includes('group: "developer"'), "the list file says how to mark a developer tool");
    assert.ok(!TOOLS.some(isDeveloper) || TOOLS.filter(isDeveloper).every((t) => t.group === "developer"));
  });

  // ---- every tool is named where people look for it (issue 130: no number to edit when a tool is added) ----
  await test("tool list: every tool is named in both READMEs, shared/feedback.js and both issue forms; the root CLAUDE.md points to the one list", () => {
    const repoFile = (...p) => readFileSync(path.join(here, "..", "..", ...p), "utf-8").replace(/\r\n/g, "\n");
    const places = {
      "README.md": repoFile("README.md"),
      "chrome-extension/README.md": read("README.md").replace(/\r\n/g, "\n"),
      "shared/feedback.js": read("shared/feedback.js"),
      ".github/ISSUE_TEMPLATE/bug.yml": repoFile(".github/ISSUE_TEMPLATE/bug.yml"),
      ".github/ISSUE_TEMPLATE/enhancement.yml": repoFile(".github/ISSUE_TEMPLATE/enhancement.yml"),
    };
    for (const t of TOOLS) {
      for (const [name, text] of Object.entries(places)) assert.ok(text.includes(t.title), `"${t.title}" is not named in ${name}`);
    }
    // The rule files do not repeat the names (rules audit 2026-12-28): they point to the one list and to the "when to use" doc.
    assert.ok(repoFile("CLAUDE.md").includes("chrome-extension/shared/tool-list.js") && repoFile("CLAUDE.md").includes("chrome-extension/docs/tools/when-to-use.md"), "the root CLAUDE.md points to the tool list");
    assert.ok(read("CLAUDE.md").includes("shared/tool-list.js") && read("CLAUDE.md").includes("docs/tools/when-to-use.md"), "chrome-extension/CLAUDE.md points to the tool list");
    assert.ok(existsSync(ext("docs", "tools", "when-to-use.md")), "docs/tools/when-to-use.md exists");
  });

  await test("docs: no tool count in the prose or package.json, and CLAUDE.md has the Adding a tool checklist", () => {
    const words = /\b(?:eleven|twelve|thirteen|fourteen|ten|nine|eight)\s+(?:read-only\s+)?(?:tools|buttons|pages)\b/i;
    const repoFile = (...p) => readFileSync(path.join(here, "..", "..", ...p), "utf-8");
    for (const [name, text] of [["README.md", repoFile("README.md")], ["CLAUDE.md", repoFile("CLAUDE.md")], ["chrome-extension/README.md", read("README.md")], ["chrome-extension/CLAUDE.md", read("CLAUDE.md")], ["package.json", read("package.json")], ...readdirSync(ext("docs", "tools")).map((n) => [`chrome-extension/docs/tools/${n}`, read(`docs/tools/${n}`)])]) {
      assert.ok(!words.test(text), `${name} spells out a tool count`);
    }
    const guide = read("CLAUDE.md");
    assert.ok(guide.includes("## Adding a tool") && guide.includes('group: "developer"') && guide.includes("shared/feedback.js") && guide.includes("shared/tool-list.js"));
  });
  // ---- the toolbar menu: short rows, sections, a filter box (issue 247) ----
  const wordCount = (text) => String(text).trim().split(/\s+/).filter(Boolean).length;
  const mainTools = TOOLS.filter((t) => !isDeveloper(t));

  await test("menu list: every description and noRecordDescription is 12 words or fewer, and names no other product", () => {
    for (const t of TOOLS) {
      assert.ok(wordCount(t.description) <= 12, `${t.id}: ${wordCount(t.description)} words`);
      if (t.noRecordDescription !== undefined) assert.ok(wordCount(t.noRecordDescription) <= 12, `${t.id} (no record): ${wordCount(t.noRecordDescription)} words`);
      assert.ok(!/inspector/i.test(`${t.description} ${t.noRecordDescription ?? ""} ${t.keywords ?? ""}`), `${t.id} names another product`);
      if (t.keywords !== undefined) assert.equal(typeof t.keywords, "string", `${t.id} keywords`);
    }
    for (const id of ["record-access", "record-fields"]) assert.equal(TOOLS.find((t) => t.id === id).noRecordDescription, "Open a record first, or paste its Id on the page.");
    assert.equal(TOOLS.find((t) => t.id === "case-routing").noRecordDescription, "Open a case first, or type its case number on the page.");
  });

  await test("menu list: every main tool has a known section, no developer tool has one, and each section sits together in the default order", () => {
    const ids = new Set(SECTIONS.map((x) => x.id));
    assert.equal(ids.size, SECTIONS.length);
    for (const x of SECTIONS) assert.ok(x.id && x.label, "a section has an id and a label");
    for (const t of mainTools) assert.ok(ids.has(t.section), `${t.id} section ${t.section}`);
    for (const t of TOOLS.filter(isDeveloper)) assert.equal(t.section, undefined, `${t.id} is a developer tool`);
    const runs = mainTools.map((t) => t.section).filter((sec, i, all) => i === 0 || sec !== all[i - 1]);
    assert.deepEqual(runs, [...new Set(runs)], "no section comes back after another one");
    assert.deepEqual(runs, SECTIONS.map((x) => x.id), "the sections come in the listed order");
    const g = menuGroups(mainTools, SECTIONS);
    assert.deepEqual(g.map((x) => x.label), SECTIONS.map((x) => x.label));
    assert.deepEqual(g.flatMap((x) => x.tools.map((t) => t.id)), mainTools.map((t) => t.id));
  });

  const pick = (...ids) => ids.map((id) => TOOLS.find((t) => t.id === id));
  await test("menuGroups: the default order gives headings, a mixed order gives one flat list, nothing shown gives nothing", () => {
    const shown = visibleTools(TOOLS, ["hierarchy", "audit-trail"], null);
    const g = menuGroups(shown, SECTIONS);
    assert.equal(g.length, 3);
    assert.ok(g.every((x) => x.label && x.tools.length > 0));
    assert.ok(!g.some((x) => x.tools.some((t) => ["hierarchy", "audit-trail"].includes(t.id))), "hidden tools are left out");
    const mixed = pick("who-has", "what-broke", "user-access");
    assert.deepEqual(menuGroups(mixed, SECTIONS), [{ id: null, label: null, tools: mixed }], "flat, in the person's order");
    const contiguous = pick("what-broke", "error-tracer", "who-has");
    assert.deepEqual(menuGroups(contiguous, SECTIONS).map((x) => [x.label, x.tools.map((t) => t.id)]), [["Problems and tickets", ["what-broke", "error-tracer"]], ["Who can see or do what", ["who-has"]]]);
    assert.deepEqual(menuGroups([], SECTIONS), []);
    assert.equal(menuGroups(pick("query"), SECTIONS)[0].label, null, "a tool with no section: flat");
    const order = cleanOrder(["error-tracer", "record-access"], TOOLS);
    const fromSaved = menuGroups(visibleTools(TOOLS, [], order), SECTIONS);
    assert.equal(fromSaved.length, 1);
    assert.deepEqual(fromSaved[0].tools.map((t) => t.id), visibleTools(TOOLS, [], order).map((t) => t.id), "the flat list keeps the order Settings shows");
  });

  await test("filterTools: every word must match the title, description or keywords (not the section label), in any case", () => {
    const ids = (text) => filterTools(mainTools, text).map((t) => t.id);
    assert.deepEqual(ids(""), mainTools.map((t) => t.id));
    assert.deepEqual(ids("   "), mainTools.map((t) => t.id));
    assert.deepEqual(ids(undefined), mainTools.map((t) => t.id));
    assert.ok(ids("SHARING").includes("record-access"), "a keyword, any case");
    assert.ok(ids("error log apex").includes("error-tracer") && ids("error log apex").length === 1, "several keywords, all must match");
    assert.ok(ids("excel").includes("field-list"), "the description");
    assert.ok(ids("audit trail").includes("audit-trail"), "the title");
    assert.ok(!ids("problems and tickets").includes("what-broke"), "section labels are not searched");
    const says = (id, w) => { const t = mainTools.find((x) => x.id === id); return [t.title, t.description, t.keywords].join(" ").toLowerCase().includes(w); };
    assert.ok(ids("field").length > 0 && ids("field").every((id) => says(id, "field")), "'field' finds only tools that say it themselves");
    assert.ok(ids("who").every((id) => says(id, "who")), "'who' is not the whole Who can see or do what section");
    assert.deepEqual(ids("zzzz"), []);
    assert.deepEqual(ids("sharing zzzz"), [], "every word has to match");
    const dev = TOOLS.filter(isDeveloper);
    assert.deepEqual(filterTools(dev, "soql").map((t) => t.id), ["query"]);
    assert.deepEqual(filterTools(dev, "deployment").map((t) => t.id), ["recent-changes"]);
    assert.ok(!ids("open a record first").includes("record-access"), "the no-record line is not searched");
  });

  await test("menu demo: ?demo=1 works only outside the extension, and nothing else turns it on", () => {
    assert.deepEqual(demoOptions("?demo=1", undefined), { home: false, devtools: false, off: false });
    assert.deepEqual(demoOptions("?demo=1&page=home&devtools=1&off=1", ""), { home: true, devtools: true, off: true });
    assert.equal(demoOptions("?demo=1", "abcdefghijklmnop"), null, "inside the extension (runtime id set) the demo is ignored");
    assert.equal(demoOptions("?demo=1&devtools=1", true), null);
    assert.equal(demoOptions("", undefined), null);
    assert.equal(demoOptions("?demo=0", undefined), null);
    assert.equal(demoOptions("?page=home&devtools=1", undefined), null, "no demo parameter, no demo");
    const js = read("menu.js");
    assert.ok(js.includes("demoOptions(globalThis.location?.search, runtimeId)"));
    assert.ok(js.includes("let runtimeId = true;") && js.includes("globalThis.chrome?.runtime?.id"), "when the runtime id cannot be read, assume the extension");
    assert.ok(js.indexOf("const demo = demoOptions") < js.indexOf("chrome.tabs.query"), "the guard comes before any tab is read");
  });

  await test("menu page: filter box, Enter on one match, arrow keys, Escape, no-match line, plain-text rows", () => {
    const js = read("menu.js"), html = read("menu.html");
    assert.ok(/<input type="search" id="filter"/.test(html) && html.includes('placeholder="Find a tool"'));
    assert.ok(js.includes("filterBox.focus()") && js.includes('"Escape"') && js.includes('"Enter"') && js.includes('"ArrowDown"') && js.includes('"ArrowUp"'));
    assert.ok(js.includes("No tool matches"));
    assert.ok(js.includes("Open a Salesforce page, then click this icon again."));
    assert.ok(js.includes("Developer tools (${shownDev.length})"));
    assert.ok(/<a id="report-bug"[\s\S]*<a id="suggest"[\s\S]*id="version"/.test(html), "footer: report a bug, suggest an improvement, version");
    assert.ok(!/\.textContent\s*=\s*[^;]*\.innerHTML|innerHTML/.test(js + html));
  });

}

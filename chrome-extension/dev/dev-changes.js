// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Development only. dev/dev_server.py adds this script to the tool pages it serves when it runs with --allow-changes (a throwaway
// Developer Edition org) or with --no-org and `&changes=1` on the address (the made-up demo). It stands in for the browser storage
// that holds "Allow changes to Salesforce", which a page on a plain web address does not have, and turns the switch on. The released
// extension has no such script and no way to ask for it: useDevStorage refuses to work inside the extension (shared/menu-settings.js).
// A small box in the corner turns the stand-in switch off and on, to try what a page does when the switch is turned off.
import { useDevStorage } from "../shared/menu-settings.js";

const store = { on: true, async get() { return { allowChanges: store.on }; }, async set() {} };
useDevStorage(store);
const listeners = new Set();
// the storage change event of a browser has no stand-in here, so the page's own listener is kept in this set
globalThis.chrome ||= {};
chrome.storage ||= {};
chrome.storage.onChanged ||= { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f) };
const set = (on) => { store.on = on; for (const f of listeners) f({ allowChanges: { newValue: on } }, "local"); };
globalThis.__devChanges = { set, get on() { return store.on; } };

const box = document.createElement("label");
box.style.cssText = "position:fixed;right:8px;bottom:8px;z-index:50;background:#fffdf8;color:#1f1b16;border:1px solid #888;border-radius:4px;padding:4px 8px;font:12px system-ui;display:flex;gap:6px;align-items:center";
const check = document.createElement("input");
check.type = "checkbox";
check.id = "dev-allow-changes";
check.checked = true;
check.addEventListener("change", () => set(check.checked));
box.append(check, "Dev: pretend \"Allow changes to Salesforce\" is on");
addEventListener("DOMContentLoaded", () => document.body.append(box));

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The page helpers shared by the pages that have search boxes with a list under them (who-grants and who-has):
// `el` builds an element (text is always set with textContent, so org data is never parsed as HTML) and `makeCombo` is the search box.
// `afterPress(fn)` is for a box's blur work (closing the list): see below. Pages with their own picker code use it too.

// `afterPress(fn)`: run a box's "leave" work (close the list, put the chosen text back) without moving the page under a held mouse button.
// The list is in the page flow, so closing it on blur (which comes at mousedown) would move a button before the mouse is released and the click would be lost.

let pointerDown = false;
let pending = [];
let hookedOn = null;

function runPending() {
  const todo = pending;
  pending = [];
  for (const fn of todo) fn();
}

function hookPointer() {
  if (typeof window === "undefined" || !window.addEventListener || hookedOn === window) return;
  hookedOn = window;
  pointerDown = false;
  window.addEventListener("pointerdown", () => { pointerDown = true; }, true);
  const up = () => { pointerDown = false; setTimeout(runPending, 0); }; // no click came (the release landed somewhere else): run it now
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", up, true);
  // The page lost focus while a button was held: the release may never reach us. Only the window's own blur counts:
  // an element's blur (the search box, which comes at mousedown) also passes through window's capture phase and must not end the press.
  window.addEventListener("blur", (e) => { if (e.target === window) up(); }, true);
  // The click is decided: run before the clicked button's own handler (capture phase on window comes first).
  window.addEventListener("click", () => { pointerDown = false; runPending(); }, true);
}

hookPointer(); // at load, so the very first mousedown on a page is seen (the first blur comes after it)

/** Run `fn` now, unless a mouse or pointer button is held down: then once, at the click (before the target's handler) or just after the release. Never twice. */
export function afterPress(fn) {
  hookPointer();
  if (!pointerDown) { fn(); return; }
  let done = false;
  pending.push(() => { if (!done) { done = true; fn(); } });
}

/** Build an element. Text is always set with textContent (org data is never parsed as HTML). */
export function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}

export const USER_NOT_FOUND = "No user found. Try a different part of the name or username.";

/** The row for a user in a search list: name, "Inactive" tag when the user is inactive, then username and profile. Match with `makeCombo({ render: renderUser })`. */
export function renderUser(u) {
  return { main: u.name, tag: u.isActive ? "" : "Inactive", small: [u.username, u.profile].filter(Boolean).join(" · ") };
}

/**
 * A search box with a list under it, usable with the keyboard (arrows, Enter, Escape).
 * `search(text)` returns {rows, total?, empty?} (or a promise of it); `render(row)` returns {main, small, tag, mono};
 * `text(row)` is what the box shows once a row is chosen. Only the newest search may draw (a late answer is dropped).
 * `openOnFocus` (default false): the list opens by click, typing, ArrowDown/ArrowUp or Alt+ArrowDown, not by the box getting the focus
 * (so a page can put the focus in the box on load without a list covering the page). `c.focusQuietly()` focuses without opening.
 * `emptyHint` is shown when nothing is typed and there are no rows; "No ... found" (`empty`) only after something is typed.
 * A search result may carry `emptyBlank`: a message that is still shown instead of the hint when nothing is typed.
 */
export function makeCombo({ input, list, search, render, text = (r) => r.label, onPick, onEnter, onClear, onDirty, minChars = 0, debounce = 0, onError, openOnFocus = false, emptyHint = "Start typing to search." }) {
  const c = { input, list, items: [], active: -1, seq: 0, timer: null, chosen: null };
  const optId = (i) => `${list.id}-opt-${i}`;

  function message(msg) {
    c.items = [];
    c.active = -1;
    list.replaceChildren(el("li", { class: "none", text: msg }));
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    input.removeAttribute("aria-activedescendant");
  }

  function draw(res, typed = "") {
    const rows = res.rows || [];
    c.items = rows;
    c.active = rows.length ? 0 : -1;
    const lis = rows.map((row, i) => {
      const r = render(row);
      return el("li", {
        role: "option", id: optId(i), "aria-selected": String(i === c.active),
        onmousedown: (e) => { e.preventDefault(); choose(row); },
        onmousemove: () => highlight(i),
      }, el("span", { class: "nm", text: r.main }), r.tag ? el("span", { class: `tag-inactive${r.tagClass ? " " + r.tagClass : ""}`, text: r.tag }) : null,
         r.small ? el("span", { class: `dev ${r.mono ? "api" : "plain"}`, text: r.small }) : null);
    });
    if (!rows.length) lis.push(el("li", { class: "none", text: typed ? res.empty || "Nothing found. Try a different word." : res.emptyBlank || emptyHint }));
    if (res.more) lis.push(el("li", { class: "none", text: `Showing the first ${rows.length}. Keep typing to narrow the list.` }));
    else if (res.total > rows.length) lis.push(el("li", { class: "none", text: `Showing the first ${rows.length} of ${res.total}. Keep typing to narrow the list.` }));
    list.replaceChildren(...lis);
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (c.active >= 0) input.setAttribute("aria-activedescendant", optId(0)); else input.removeAttribute("aria-activedescendant");
  }

  function highlight(i) {
    if (i < 0 || i >= c.items.length) return;
    c.active = i;
    [...list.querySelectorAll("li[role=option]")].forEach((li, j) => li.setAttribute("aria-selected", String(j === i)));
    const li = document.getElementById(optId(i));
    if (li) { li.scrollIntoView({ block: "nearest" }); input.setAttribute("aria-activedescendant", li.id); }
  }

  /** True while the box says something other than the chosen row (typed over it, or emptied) and nothing new is chosen yet. */
  c.isDirty = () => !!c.chosen && input.value !== text(c.chosen);

  function choose(row) {
    c.chosen = row;
    input.value = text(row);
    c.close();
    onPick(row);
    onDirty?.();
  }

  /** Leaving the box without choosing: the chosen text comes back (and with it the same answer); an emptied box clears the choice. */
  function leave() {
    c.close();
    if (c.chosen && input.value.trim() === "") {
      c.chosen = null;
      input.value = "";
      onClear?.();
    } else {
      input.value = c.chosen ? text(c.chosen) : "";
    }
    onDirty?.();
  }

  c.open = () => {
    clearTimeout(c.timer);
    const typed = (c.chosen && input.value === text(c.chosen) ? "" : input.value).trim();
    const mine = ++c.seq;
    if (typed.length < minChars) { message(`Type at least ${minChars} letters.`); return; }
    const run = () => {
      let r;
      try { r = search(typed); } catch (e) { if (mine === c.seq) { message("The search did not work."); onError?.(e); } return; }
      if (r && typeof r.then === "function") {
        message("Loading…");
        r.then((res) => { if (mine === c.seq) draw(res, typed); }, (e) => { if (mine === c.seq) { message("The search did not work."); onError?.(e); } });
      } else draw(r, typed);
    };
    if (debounce) { message("Searching…"); c.timer = setTimeout(run, debounce); } else run();
  };

  c.close = () => {
    clearTimeout(c.timer);
    c.seq++;
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };

  /** Set or clear the chosen row from code (no onPick). */
  c.set = (row) => { c.chosen = row || null; input.value = row ? text(row) : ""; onDirty?.(); };
  c.disable = (off, placeholder) => { input.disabled = off; if (placeholder) input.placeholder = placeholder; if (off) c.close(); };

  /** Focus the box without opening the list. */
  c.focusQuietly = () => { c.quiet = true; try { input.focus(); } finally { c.quiet = false; } };

  input.addEventListener("focus", () => { input.select(); if (openOnFocus && !c.quiet) c.open(); });
  input.addEventListener("click", () => { if (list.hidden) c.open(); });
  input.addEventListener("input", () => { c.open(); onDirty?.(); });
  input.addEventListener("blur", () => afterPress(leave));
  input.addEventListener("keydown", (e) => {
    if (list.hidden && (e.key === "ArrowDown" || e.key === "ArrowUp")) { c.open(); e.preventDefault(); return; }
    if (e.key === "ArrowDown") { highlight(Math.min(c.active + 1, c.items.length - 1)); e.preventDefault(); }
    else if (e.key === "ArrowUp") { highlight(Math.max(c.active - 1, 0)); e.preventDefault(); }
    else if (e.key === "Enter" && !list.hidden && c.active >= 0) { choose(c.items[c.active]); e.preventDefault(); }
    else if (e.key === "Enter" && list.hidden && onEnter) { onEnter(); e.preventDefault(); }
    else if (e.key === "Escape") leave();
  });
  return c;
}

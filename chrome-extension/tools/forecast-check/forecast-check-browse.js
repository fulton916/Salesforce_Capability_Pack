// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The "Browse" panel of the Forecast setup check: the roles and territories with gaps as a tree, to pick one without
// knowing its name. What is in the tree and which rows show is worked out in forecast-check-logic.js (placeTree, treeRows);
// this file draws the rows and handles the mouse and the keyboard (the WAI-ARIA tree pattern: one row is in the tab order).
import { el } from "../../shared/combo.js";
import { TREE_ROWS, openAtFirst, panelRoom, plural, revealPlace, treeRows } from "./forecast-check-logic.js";

const nf = (n) => Number(n).toLocaleString("en-US");
const NOTE = "Only places with gaps, most gaps first. Each count includes everything below.";
const NOTE_EMPTY = "None of the gaps belongs to a role or territory.";

/**
 * `button` opens and closes `panel`, which holds the line `note` and the tree `box`. `picked()` is the id of the picked
 * place or ""; `onPick(option)` gets the place chosen. Returns {reset(tree), open(), close()}; `reset` is for a new model.
 */
export function makeBrowse({ button, panel, note, box, picked, onOpen, onPick }) {
  let tree = null;
  let open = new Set(); // the ids whose places below are showing
  let limits = new Map(); // how many of a long list are drawn, when more than the first TREE_ROWS
  let groups = []; // [{key, node, rows}]: what is drawn now
  let rows = []; // the rows of all groups, top to bottom
  let index = new Map(); // row key -> its place in `rows`
  const drawn = new Map(); // row key -> {li, name, fold, count}
  let current = ""; // the key of the row that has the focus, or gets it next
  let marked = ""; // the id drawn as picked

  // ---------- drawing ----------

  function moreWords(row) {
    return { name: `Show ${nf(Math.min(TREE_ROWS, row.left))} more`, count: `${nf(row.left)} not shown` };
  }

  function drawRow(row) {
    const o = row.more ? null : tree.byId.get(row.id);
    const words = o ? { name: o.main, count: `${nf(o.gaps)} ${plural(o.gaps, "gap", "gaps")}` } : moreWords(row);
    const folds = !!o && tree.below.has(o.id);
    const isOpen = folds && open.has(o.id);
    const fold = folds ? el("span", { class: "fold", "aria-hidden": "true", text: isOpen ? "▾" : "▸" }) : null;
    const name = el("span", { class: "nm", text: words.name });
    const count = el("span", { class: "count", text: words.count });
    const li = el("div", {
      class: o ? "place" : "place more", role: "treeitem", tabindex: row.key === current ? "0" : "-1", style: `--d: ${row.level}`,
      "aria-level": row.level, "aria-posinset": row.pos, "aria-setsize": row.size, "aria-label": `${words.name}, ${words.count}`,
      "aria-expanded": folds ? String(isOpen) : null, "aria-selected": o ? String(o.id === marked) : null,
    }, el("span", { class: "indent", "aria-hidden": "true" }), fold || el("span", { class: "spacer", "aria-hidden": "true" }), name, count);
    fold?.addEventListener("click", () => toggle(row.id));
    li.addEventListener("click", (e) => { if (!fold || e.target !== fold) act(row.key); });
    drawn.set(row.key, { li, name, fold, count });
    return li;
  }

  /** Bring a group's rows up to date. Only the part between the unchanged rows above and below is taken out or put in, so
   *  the row being pressed stays in the page. */
  function drawGroup(group) {
    const old = group.rows;
    const now = treeRows(tree, group.key, open, limits);
    const shorter = Math.min(old.length, now.length);
    let head = 0;
    while (head < shorter && old[head].key === now[head].key) head++;
    let tail = 0;
    while (tail < shorter - head && old.at(-1 - tail).key === now.at(-1 - tail).key) tail++;
    const next = tail ? drawn.get(old.at(-tail).key).li : null;
    for (const row of old.slice(head, old.length - tail)) {
      group.node.removeChild(drawn.get(row.key).li);
      drawn.delete(row.key);
    }
    for (const row of now.slice(head, now.length - tail)) group.node.insertBefore(drawRow(row), next);
    for (const row of now) {
      if (!row.more) continue;
      const words = moreWords(row);
      const { li, name, count } = drawn.get(row.key);
      name.textContent = words.name;
      count.textContent = words.count;
      li.setAttribute("aria-label", `${words.name}, ${words.count}`);
    }
    group.rows = now;
  }

  function draw() {
    for (const group of groups) drawGroup(group);
    rows = groups.flatMap((g) => g.rows);
    index = new Map(rows.map((r, i) => [r.key, i]));
    const deep = rows.reduce((n, r) => Math.max(n, r.level), 1);
    box.setAttribute("style", `--deep: ${deep}`);
    // the CSS shares 200px of indent among the levels; under 10px a level, guide lines would be stripes
    box.className = 200 / Math.max(1, deep - 1) < 10 ? "tree flat" : "tree";
  }

  /** The empty groups of a new model. Labels only when there are both roles and territories. */
  function start() {
    const label = tree.groups.filter((g) => g.kind).length > 1;
    groups = tree.groups.map((g) => {
      const node = el("div", { class: "group", role: g.label ? "group" : "none", "aria-label": g.label || null },
        label && g.label ? el("div", { class: "group-label", "aria-hidden": "true", text: g.label }) : null);
      return { key: g.key, node, rows: [] };
    });
    box.replaceChildren(...groups.map((g) => g.node));
    note.textContent = groups.length ? NOTE : NOTE_EMPTY;
  }

  /** Show which place is picked. */
  function mark(id) {
    drawn.get(marked)?.li.setAttribute("aria-selected", "false");
    marked = id;
    drawn.get(marked)?.li.setAttribute("aria-selected", "true");
  }

  // ---------- moving and choosing ----------

  function goTo(key) {
    drawn.get(current)?.li.setAttribute("tabindex", "-1");
    current = key;
    const { li } = drawn.get(key);
    li.setAttribute("tabindex", "0");
    li.focus({ preventScroll: true });
    show(li);
  }

  /** Bring a row into view by scrolling the tree's box only: scrollIntoView would move the page too. */
  function show(li) {
    const row = li.getBoundingClientRect?.();
    if (!row) return;
    const view = box.getBoundingClientRect();
    if (row.top < view.top) box.scrollTop -= view.top - row.top;
    else if (row.bottom > view.bottom) box.scrollTop += Math.min(row.bottom - view.bottom, row.top - view.top);
  }

  function toggle(id) {
    if (open.has(id)) open.delete(id);
    else open.add(id);
    const { li, fold } = drawn.get(id);
    fold.textContent = open.has(id) ? "▾" : "▸";
    li.setAttribute("aria-expanded", String(open.has(id)));
    draw();
    goTo(id);
  }

  function showMore(row) {
    const from = tree.below.get(row.more).length - row.left;
    limits.set(row.more, from + TREE_ROWS);
    draw();
    goTo(tree.below.get(row.more)[from]); // carry on from the first new row
  }

  /** A click or Enter on a row. */
  function act(key) {
    const row = rows[index.get(key)];
    if (row.more) { showMore(row); return; }
    close(true);
    if (row.id !== picked()) onPick(tree.byId.get(row.id));
  }

  function onKey(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "Escape") { e.preventDefault(); close(true); return; }
    const at = index.get(current);
    if (at === undefined) return;
    const row = rows[at];
    const step = {
      ArrowDown: () => { if (at + 1 < rows.length) goTo(rows[at + 1].key); },
      ArrowUp: () => { if (at > 0) goTo(rows[at - 1].key); },
      Home: () => goTo(rows[0].key),
      End: () => goTo(rows.at(-1).key),
      ArrowRight: () => {
        if (row.more || !tree.below.has(row.id)) return;
        if (open.has(row.id)) goTo(rows[at + 1].key);
        else toggle(row.id);
      },
      ArrowLeft: () => {
        if (!row.more && open.has(row.id) && tree.below.has(row.id)) { toggle(row.id); return; }
        const parent = row.more ? row.more : tree.parent.get(row.id);
        if (index.has(parent)) goTo(parent);
      },
      Enter: () => act(row.key),
      " ": () => act(row.key),
    }[e.key];
    if (!step) return;
    e.preventDefault();
    step();
  }

  // ---------- opening and closing ----------

  /** Put the panel on the side of the button that has room, no taller than that room. */
  function fit() {
    const at = button.getBoundingClientRect?.();
    if (!at || !globalThis.innerHeight) return;
    const { up, max } = panelRoom(at.top, at.bottom, globalThis.innerHeight);
    panel.className = up ? "browse up" : "browse";
    panel.setAttribute("style", `max-height: ${max}px`);
  }

  function openPanel() {
    if (!tree || !panel.hidden) return;
    onOpen?.();
    if (!groups.length) start();
    const id = picked();
    if (id) revealPlace(tree, id, open, limits);
    draw();
    mark(id);
    fit();
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    const first = index.has(id) ? id : index.has(current) ? current : rows[0]?.key;
    if (first) goTo(first);
    else panel.focus({ preventScroll: true }); // nothing to list: Escape still works
  }

  function close(back = false) {
    if (panel.hidden) return;
    if (back) button.focus({ preventScroll: true }); // before it is hidden, so the focus is never lost
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }

  /** The focus went to something else on the page (not: the window lost it, or a press on nothing). */
  function onLeave(e) {
    const to = e.relatedTarget;
    if (to && to !== button && !panel.contains(to)) close();
  }

  button.addEventListener("click", () => (panel.hidden ? openPanel() : close(true)));
  button.addEventListener("keydown", (e) => { if (e.key === "Escape") close(true); });
  panel.addEventListener("keydown", onKey);
  for (const n of [button, panel]) n.addEventListener("focusout", onLeave);
  addEventListener("resize", () => { if (!panel.hidden) fit(); });
  addEventListener("pointerdown", (e) => { if (!panel.contains(e.target) && !button.contains(e.target)) close(); }, true);

  return {
    open: openPanel,
    close: () => close(),
    reset(newTree) {
      close();
      tree = newTree;
      open = openAtFirst(tree);
      limits = new Map();
      groups = [];
      rows = [];
      index = new Map();
      drawn.clear();
      box.replaceChildren();
      current = "";
      marked = "";
    },
  };
}

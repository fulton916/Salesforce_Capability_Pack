// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A list that draws only the rows on screen, so thousands of people stay quick. Every row has the same height.

/** Which rows to draw: {start, end (exclusive), top (pixels above the first drawn row), height (of the whole list)}. Pure. */
export function windowRange(scrollTop, viewHeight, rowHeight, total, overscan = 6) {
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(total, Math.ceil((scrollTop + viewHeight) / rowHeight) + overscan);
  const start = Math.min(first, total);
  return { start, end: Math.max(start, last), top: start * rowHeight, height: total * rowHeight };
}

/**
 * `container` is a block element with a fixed height and `overflow: auto` (see who-has.css). `renderRow(item, index)` returns a Node for
 * one row (set text with textContent). `setItems(list)` draws it from the top; `redraw()` draws the same list again (scroll kept).
 */
export function createVirtualList({ container, rowHeight, renderRow, overscan = 6, label = "List" }) {
  const spacer = document.createElement("div");
  const rows = document.createElement("div");
  spacer.className = "vspace";
  rows.className = "vrows";
  spacer.append(rows);
  container.replaceChildren(spacer);
  container.setAttribute("role", "list");
  container.setAttribute("aria-label", label);
  container.tabIndex = 0;
  let items = [];
  let frame = 0;

  function draw() {
    frame = 0;
    const view = container.clientHeight || 480;
    const w = windowRange(container.scrollTop, view, rowHeight, items.length, overscan);
    spacer.style.height = `${w.height}px`;
    rows.style.transform = `translateY(${w.top}px)`;
    const nodes = [];
    for (let i = w.start; i < w.end; i++) {
      const n = renderRow(items[i], i);
      n.setAttribute("role", "listitem");
      n.setAttribute("aria-posinset", String(i + 1));
      n.setAttribute("aria-setsize", String(items.length));
      n.style.height = `${rowHeight}px`;
      nodes.push(n);
    }
    rows.replaceChildren(...nodes);
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(draw); };
  container.addEventListener("scroll", schedule);

  return {
    setItems(list) { items = list; container.scrollTop = 0; draw(); },
    redraw: draw,
    get drawn() { return rows.childElementCount; },
  };
}

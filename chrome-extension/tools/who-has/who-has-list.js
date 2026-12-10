// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A list that draws only the rows on screen, so thousands of people stay quick. Rows can have different heights: each drawn row
// is measured, rows not drawn yet count with the average measured height, and a running total (offsets) places everything.

/** The height an undrawn row is guessed to have: the average of the measured ones (0 = not measured), else `fallback`. Pure. */
export function estimateHeight(heights, fallback) {
  let sum = 0;
  let n = 0;
  for (const h of heights) if (h > 0) { sum += h; n++; }
  return n ? sum / n : fallback;
}

/** offsets[i] = pixels above row i; offsets[n] = the whole height. Unmeasured rows (0) count as `estimate`. Pure. */
export function buildOffsets(heights, estimate) {
  const offsets = new Float64Array(heights.length + 1);
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = offsets[i] + (heights[i] > 0 ? heights[i] : estimate);
  return offsets;
}

/** The row that contains pixel `y` (the first row for y < 0, the last for y past the end, 0 for an empty list). Pure. */
export function rowAt(offsets, y) {
  const n = offsets.length - 1;
  if (n <= 0 || y <= 0) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** Which rows to draw: {start, end (exclusive), top (pixels above the first drawn row), height (of the whole list)}. Pure. */
export function windowRange(offsets, scrollTop, viewHeight, overscan = 6) {
  const total = offsets.length - 1;
  if (total <= 0) return { start: 0, end: 0, top: 0, height: 0 };
  const height = offsets[total];
  if (scrollTop >= height) return { start: total, end: total, top: height, height };
  const first = Math.max(0, rowAt(offsets, scrollTop) - overscan);
  const last = Math.min(total, rowAt(offsets, scrollTop + viewHeight) + 1 + overscan);
  return { start: first, end: Math.max(first, last), top: offsets[first], height };
}

/** Store the measured heights of the drawn rows `start...`. Returns true when one changed by more than half a pixel. Pure (changes `heights`). */
export function applyMeasured(heights, start, measured) {
  let changed = false;
  for (let i = 0; i < measured.length; i++) {
    const h = measured[i];
    if (!(h > 0) || start + i >= heights.length) continue;
    if (Math.abs(h - heights[start + i]) > 0.5) { heights[start + i] = h; changed = true; }
  }
  return changed;
}

/**
 * `container` is a block element with a fixed height and `overflow: auto` (see who-has.css). `renderRow(item, index)` returns a Node for
 * one row (set text with textContent; do not give it a fixed height). `rowHeight` is only the first guess for rows not yet drawn.
 * `setItems(list)` draws it from the top; `redraw()` draws the same list again (scroll kept); heights are measured again when the width changes.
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
  let heights = [];
  let offsets = buildOffsets(heights, rowHeight);
  let frame = 0;
  let width = -1;

  function rebuild() { offsets = buildOffsets(heights, estimateHeight(heights, rowHeight)); }

  function draw(pass = 0) {
    frame = 0;
    if (container.clientWidth !== width) { width = container.clientWidth; heights = new Array(items.length).fill(0); rebuild(); }
    const view = container.clientHeight || 480;
    const w = windowRange(offsets, container.scrollTop, view, overscan);
    spacer.style.height = `${w.height}px`;
    rows.style.transform = `translateY(${w.top}px)`;
    const nodes = [];
    for (let i = w.start; i < w.end; i++) {
      const n = renderRow(items[i], i);
      n.setAttribute("role", "listitem");
      n.setAttribute("aria-posinset", String(i + 1));
      n.setAttribute("aria-setsize", String(items.length));
      nodes.push(n);
    }
    rows.replaceChildren(...nodes);
    if (!width || pass >= 3) return; // hidden (no width to measure with), or enough passes
    const measured = nodes.map((n) => n.getBoundingClientRect().height);
    // Keep what the reader is looking at in place when rows above it change height.
    const anchor = rowAt(offsets, container.scrollTop);
    const into = container.scrollTop - offsets[anchor];
    if (applyMeasured(heights, w.start, measured)) {
      rebuild();
      if (container.scrollTop > 0) container.scrollTop = offsets[anchor] + into;
      draw(pass + 1);
    }
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => draw()); };
  container.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  if (typeof ResizeObserver === "function") new ResizeObserver(schedule).observe(container);

  return {
    setItems(list) { items = list; heights = new Array(list.length).fill(0); rebuild(); container.scrollTop = 0; draw(); },
    redraw() { draw(); },
    get drawn() { return rows.childElementCount; },
  };
}

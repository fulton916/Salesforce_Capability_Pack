// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A disabled button says why, in words next to it. `setDisabledReason(button, reason)`: with a reason the button is
// disabled and the reason shows right after it (and is read with it, through aria-describedby); with an empty reason the
// button is enabled and the words are gone. Text is set with textContent only.

import { el } from "./combo.js";

/** The id of the reason text for a button (the button needs an id; one is made when it has none). */
let counter = 0;
function reasonSpan(button) {
  if (!button.id) button.id = `btn-reason-owner-${++counter}`;
  const id = `${button.id}-reason`;
  let span = button.nextElementSibling && button.nextElementSibling.id === id ? button.nextElementSibling : null;
  if (!span) {
    span = el("span", { class: "disabled-reason", id });
    span.hidden = true;
    button.after(span);
  }
  return span;
}

export function setDisabledReason(button, reason) {
  const span = reasonSpan(button);
  const ids = (button.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean).filter((x) => x !== span.id);
  const text = String(reason || "").trim();
  if (text) {
    button.disabled = true;
    span.textContent = text;
    span.hidden = false;
    ids.push(span.id);
  } else {
    button.disabled = false;
    span.textContent = "";
    span.hidden = true;
  }
  if (ids.length) button.setAttribute("aria-describedby", ids.join(" "));
  else button.removeAttribute("aria-describedby");
  return span;
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// CSV text for downloads. Pure.

/** A plain negative number: a minus, digits (optional well-formed comma groups), an optional decimal part, an optional % and nothing else. */
const PLAIN_NEGATIVE = /^-(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;

/** True when `toCsv` puts an apostrophe in front of this cell. Org text opened in Excel: a leading = + - @ tab or CR would run
 *  as a formula. A plain negative number such as "-96.797" is left alone (it is a number, not a formula). Everything that starts
 *  with + is guarded, because Excel would calculate "+1-555-0100". */
export function csvGuards(v) {
  return typeof v === "string" && /^[=+\-@\t\r]/.test(v) && !PLAIN_NEGATIVE.test(v);
}

/** RFC 4180 CSV with a BOM so Excel opens UTF-8 correctly. */
export function toCsv(rows) {
  const esc = (v) => {
    let s = String(v ?? "");
    if (csvGuards(v)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + rows.map((r) => r.map(esc).join(",")).join("\r\n") + "\r\n";
}

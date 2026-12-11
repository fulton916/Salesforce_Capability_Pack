// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Run a query (SOQL): the pure parts. No browser, no network. Everything the tests exercise is here:
// the check that runs before any request, the suggestions while typing, turning rows into columns, sorting,
// filtering, the CSV and Excel text, and Salesforce's error messages in plain words.

export const PAUSE_AT = 10000; // one read stops here and offers "Read more"
export const MAX_ROWS = 200000; // the most this page holds in memory, all reads together
export const MAX_QUERY_URL = 14000; // the longest encoded query that fits a read request
export const MAX_HISTORY = 20;
export const MAX_SUGGESTIONS = 40;

export const EXAMPLE_QUERY = "SELECT Id, Name, CreatedDate FROM Account ORDER BY CreatedDate DESC LIMIT 100";
export const OBJECT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const OBJECT_ID_KEY = /^01I[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/** The query to start from for the object of the Salesforce page the person came from, or the simple example. */
export function starterQuery(ctx) {
  const o = ctx && ctx.object;
  if (typeof o === "string" && OBJECT_NAME.test(o) && !OBJECT_ID_KEY.test(o)) return { soql: `SELECT FIELDS(STANDARD) FROM ${o} LIMIT 100`, object: o };
  return { soql: EXAMPLE_QUERY, object: "" };
}

// ---------- reading the text of a query ----------

/**
 * Split SOQL into tokens: {type, start, end, text}. Types: "word", "number", "string" (quotes included; `closed` says whether
 * it ended), "comment" (`/* *\/`, `//` and `--` forms; `closed`), "other" (one printable character) and "bad" (a control
 * character, or anything outside plain ASCII, outside quotes and comments). White space is skipped. Nothing is removed or
 * rewritten, so offsets point into the original text.
 */
export function tokenize(text) {
  const s = String(text ?? "");
  const out = [];
  const n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (c === " " || c === "\t" || c === "\r" || c === "\n" || c === "\f") { i++; continue; }
    if (c === "'") {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (s[j] === "\\") { j += 2; continue; }
        if (s[j] === "'") { closed = true; j++; break; }
        j++;
      }
      const end = Math.min(j, n);
      out.push({ type: "string", start: i, end, text: s.slice(i, end), closed });
      i = end;
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      const at = s.indexOf("*/", i + 2);
      const end = at < 0 ? n : at + 2;
      out.push({ type: "comment", start: i, end, text: s.slice(i, end), closed: at >= 0, block: true });
      i = end;
      continue;
    }
    if ((c === "/" && s[i + 1] === "/") || (c === "-" && s[i + 1] === "-")) {
      let end = i;
      while (end < n && s[end] !== "\n" && s[end] !== "\r") end++;
      out.push({ type: "comment", start: i, end, text: s.slice(i, end), closed: true, block: false });
      i = end;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(s[j])) j++;
      out.push({ type: "word", start: i, end: j, text: s.slice(i, j) });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9.]/.test(s[j])) j++; // letters start a new word, so "5FOR" is the number 5 and the word FOR
      out.push({ type: "number", start: i, end: j, text: s.slice(i, j) });
      i = j;
      continue;
    }
    const code = s.charCodeAt(i);
    out.push({ type: code < 32 || code > 126 ? "bad" : "other", start: i, end: i + 1, text: c });
    i++;
  }
  return out;
}

/** Row and column (both from 1, as Salesforce counts them) of an offset in `text`. */
export function rowCol(text, offset) {
  const s = String(text ?? "").slice(0, Math.max(0, offset));
  const row = (s.match(/\n/g) || []).length + 1;
  return { row, col: s.length - (s.lastIndexOf("\n") + 1) + 1 };
}

/** The offset of a row and column (from 1) in `text`, or -1 when the text has no such place. */
export function offsetOf(text, row, col) {
  const s = String(text ?? "");
  let off = 0;
  for (let r = 1; r < row; r++) {
    const nl = s.indexOf("\n", off);
    if (nl < 0) return -1;
    off = nl + 1;
  }
  const at = off + col - 1;
  return col >= 1 && at <= s.length ? at : -1;
}

const DML_WORDS = new Set("UPDATE DELETE INSERT UPSERT MERGE UNDELETE".split(" "));
const DML_TEXT = "This page only reads data; it cannot change anything.";
const REFUSAL_TAIL = "Only a plain SELECT is run here.";

function refusal(text, tok, reason, word) {
  const rc = tok ? rowCol(text, tok.start) : null;
  return { ok: false, reason, at: tok ? tok.start : null, row: rc?.row ?? null, col: rc?.col ?? null, word: word || null };
}

/**
 * The check that runs before any request is made. `{ok: true, soql}` when the text is one plain SELECT, where `soql` is
 * what is sent: the same text with comments and a final semicolon blanked out with spaces (line breaks kept, so the position
 * Salesforce reports is the same place in the box). `{ok: false, reason, at, row, col}` otherwise, with `reason` in plain words.
 *
 * Refused: anything that does not start with SELECT; more than one statement; text that cannot be read with certainty
 * (an open quote or comment, a character outside plain ASCII, a control character); the clauses FOR VIEW, FOR REFERENCE,
 * FOR UPDATE and UPDATE TRACKING / UPDATE VIEWSTAT (they change "recently viewed" data or lock records) and the words
 * UPDATE, DELETE, INSERT, UPSERT, MERGE and UNDELETE. Words are only looked for outside quotes, so `WHERE Name = 'For View'`
 * is fine. The check works on tokens, so line breaks, tabs, extra spaces and comments between the words do not hide a clause.
 */
export function checkQuery(text) {
  const s = typeof text === "string" ? text : "";
  if (!s.trim()) return { ok: false, reason: "Type a query first.", at: null, row: null, col: null, word: null };
  const tokens = tokenize(s);
  for (const t of tokens) {
    if (t.type === "string" && !t.closed) return refusal(s, t, "A quote is not closed. Every ' needs a matching ' (a quote inside text is written \\').");
    if (t.type === "comment" && t.block && !t.closed) return refusal(s, t, "A comment is not closed. A comment that starts with /* must end with */.");
    if (t.type === "bad") {
      return refusal(s, t, `The query has a character that is not allowed outside quotes (${t.text.charCodeAt(0) < 32 ? "a control character" : `"${t.text}", code ${t.text.charCodeAt(0)}`}). It may have come from pasted text. Type it again as a plain letter, digit or space. ${REFUSAL_TAIL}`);
    }
  }
  const sig = tokens.filter((t) => t.type !== "comment");
  if (!sig.length) return { ok: false, reason: "Type a query first. The text has only comments.", at: null, row: null, col: null, word: null };
  const first = sig[0];
  if (first.type !== "word" || first.text.toUpperCase() !== "SELECT") {
    const w = first.type === "word" ? first.text.toUpperCase() : "";
    const why = DML_WORDS.has(w) ? `${DML_TEXT} A query must start with SELECT.`
      : w === "FIND" ? "A search (SOSL, FIND) is not a query. This page runs SELECT queries."
      : "A query must start with SELECT. This page runs one SELECT query at a time.";
    return refusal(s, first, why, w);
  }
  let last = sig.length - 1;
  let semicolon = null;
  if (sig[last].type === "other" && sig[last].text === ";") { semicolon = sig[last]; last--; }
  for (let i = 0; i <= last; i++) {
    const t = sig[i];
    if (t.type === "other" && t.text === ";") return refusal(s, t, `More than one statement: this page runs one query at a time. Remove the text after the semicolon. ${REFUSAL_TAIL}`);
    if (t.type !== "word") continue;
    const w = t.text.toUpperCase();
    const next = sig[i + 1] && sig[i + 1].type === "word" ? sig[i + 1].text.toUpperCase() : "";
    if (w === "FOR") {
      if (next === "VIEW" || next === "REFERENCE") {
        return refusal(s, t, `FOR ${next} is not allowed. It records the rows in the "recently viewed" list in Salesforce, which is a change. Remove it; the query still reads the same rows.`, `FOR ${next}`);
      }
      if (next === "UPDATE") return refusal(s, t, "FOR UPDATE is not allowed. It locks the rows, which is not a plain read. Remove it.", "FOR UPDATE");
      return refusal(s, t, "FOR is not allowed here. The clauses FOR VIEW, FOR REFERENCE and FOR UPDATE change data in Salesforce, and no other use of FOR is a plain read. Remove it.", "FOR");
    }
    if (w === "UPDATE") {
      const tail = next === "TRACKING" || next === "VIEWSTAT" ? ` UPDATE ${next} writes to the "recently viewed" data.` : "";
      return refusal(s, t, `UPDATE is not allowed.${tail} ${DML_TEXT} Remove it.`, "UPDATE");
    }
    if (w === "TRACKING" || w === "VIEWSTAT") return refusal(s, t, `${w} is not allowed. It belongs to UPDATE ${w}, which writes to the "recently viewed" data. Remove it.`, w);
    if (DML_WORDS.has(w)) return refusal(s, t, `${w} is not allowed. ${DML_TEXT} If ${w} is a field name, write it with its relationship (for example Parent.${t.text}) or ask for the field some other way.`, w);
  }
  // What is sent: comments and the final semicolon become spaces of the same length, so positions stay the same.
  const chars = s.split("");
  const blank = (a, b) => { for (let k = a; k < b; k++) if (chars[k] !== "\n" && chars[k] !== "\r") chars[k] = " "; };
  for (const t of tokens) if (t.type === "comment") blank(t.start, t.end);
  if (semicolon) blank(semicolon.start, semicolon.end);
  const soql = chars.join("");
  if (encodeURIComponent(soql).length > MAX_QUERY_URL) {
    return { ok: false, reason: "The query is too long to send (the limit is about 14,000 characters once it is encoded). Shorten it, for example with fewer fields.", at: null, row: null, col: null, word: null };
  }
  return { ok: true, soql, hadComments: tokens.some((t) => t.type === "comment") };
}

// ---------- reading the select list (the order of the columns) ----------

const AGGREGATES = new Set(["COUNT", "COUNT_DISTINCT", "SUM", "AVG", "MIN", "MAX", "GROUPING"]);
const WRAPPERS = new Set(["TOLABEL", "CONVERTCURRENCY", "FORMAT", "CONVERTTIMEZONE"]);

/**
 * The items of the select list of the outer query, in order: {kind, ...}. Kinds: "field" ({path}), "child" ({name}: a
 * subquery, named by its FROM), "aggregate" ({alias, expr, index}: alias, or `expr0`, `expr1`... for the unnamed ones),
 * "wrapped" (toLabel(Field) and the like: {path}), "wild" (FIELDS(...) or TYPEOF: the columns come from the data) and
 * "count" (COUNT() with nothing inside; the answer is a number only). Never throws: text it cannot read gives [].
 */
export function selectItems(soql) {
  const toks = tokenize(soql).filter((t) => t.type !== "comment");
  let i = toks.findIndex((t) => t.type === "word" && t.text.toUpperCase() === "SELECT");
  if (i < 0) return [];
  i++;
  const parts = [[]];
  let depth = 0;
  for (; i < toks.length; i++) {
    const t = toks[i];
    if (t.type === "other" && t.text === "(") depth++;
    else if (t.type === "other" && t.text === ")") depth--;
    else if (depth === 0 && t.type === "word" && t.text.toUpperCase() === "FROM") break;
    else if (depth === 0 && t.type === "other" && t.text === ",") { parts.push([]); continue; }
    parts[parts.length - 1].push(t);
  }
  const items = [];
  let exprIndex = 0;
  for (const p of parts) {
    if (!p.length) continue;
    const head = p[0];
    const up = (t) => (t && t.type === "word" ? t.text.toUpperCase() : "");
    if (head.type === "other" && head.text === "(") {
      // a subquery: its FROM names the child relationship
      let d = 0;
      let name = "";
      for (let k = 0; k < p.length; k++) {
        const t = p[k];
        if (t.type === "other" && t.text === "(") d++;
        else if (t.type === "other" && t.text === ")") d--;
        else if (d === 1 && up(t) === "FROM" && p[k + 1] && p[k + 1].type === "word") { name = p[k + 1].text; break; }
      }
      items.push({ kind: "child", name, from: head.start + 1, to: p[p.length - 1].end - 1 });
      continue;
    }
    if (head.type !== "word") continue;
    const next = p[1];
    if (up(head) === "TYPEOF") { items.push({ kind: "wild" }); continue; }
    if (next && next.type === "other" && next.text === "(") {
      const fn = up(head);
      if (fn === "FIELDS") { items.push({ kind: "wild" }); continue; }
      // find the closing paren, then an optional alias
      let d = 0;
      let close = -1;
      for (let k = 1; k < p.length; k++) {
        if (p[k].type === "other" && p[k].text === "(") d++;
        else if (p[k].type === "other" && p[k].text === ")") { d--; if (d === 0) { close = k; break; } }
      }
      const inner = close > 2 ? p.slice(2, close) : [];
      const aliasTok = close >= 0 ? p[close + 1] : null;
      const alias = aliasTok && aliasTok.type === "word" && up(aliasTok) !== "AS" ? aliasTok.text : aliasTok && up(aliasTok) === "AS" && p[close + 2] ? p[close + 2].text : "";
      const expr = p.slice(0, close + 1).map((t) => t.text).join("");
      if (fn === "COUNT" && !inner.length && !alias) { items.push({ kind: "count" }); continue; }
      if (WRAPPERS.has(fn) && inner.length && inner.every((t) => t.type === "word" || (t.type === "other" && t.text === ".")) && !alias) {
        items.push({ kind: "wrapped", path: inner.map((t) => t.text).join(""), expr });
        continue;
      }
      items.push({ kind: "aggregate", alias, expr, index: alias ? null : exprIndex++, aggregate: AGGREGATES.has(fn) });
      continue;
    }
    // a plain field, maybe with dots, maybe an alias after it
    let path = head.text;
    let k = 1;
    while (p[k] && p[k].type === "other" && p[k].text === "." && p[k + 1] && p[k + 1].type === "word") { path += "." + p[k + 1].text; k += 2; }
    const alias = p[k] && p[k].type === "word" ? p[k].text : "";
    items.push({ kind: "field", path, alias });
  }
  return items;
}

/** The word after the first top-level FROM (the object a query reads), or "". */
export function queryObject(soql) {
  const toks = tokenize(soql).filter((t) => t.type !== "comment");
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.type === "other" && t.text === "(") depth++;
    else if (t.type === "other" && t.text === ")") depth--;
    else if (depth === 0 && t.type === "word" && t.text.toUpperCase() === "FROM") return toks[i + 1] && toks[i + 1].type === "word" ? toks[i + 1].text : "";
  }
  return "";
}

// ---------- rows and columns ----------

const isChildList = (v) => v && typeof v === "object" && !Array.isArray(v) && Array.isArray(v.records) && typeof v.totalSize === "number";

/** A compound value (an address or a location) as one line of text. */
function compoundText(o) {
  const parts = [];
  for (const [k, v] of Object.entries(o)) {
    if (k === "attributes" || v === null || v === undefined || typeof v === "object") continue;
    parts.push(String(v));
  }
  return parts.join(", ");
}

/**
 * One record as a flat object: related records become dotted columns (`Owner.Name`), a child list becomes one cell
 * {child: true, total, done, rows (flattened), name}, a compound value (address) becomes one line of text. `attributes`
 * is dropped. Values are otherwise kept as Salesforce sent them (strings, numbers, booleans, null).
 */
export function flattenRecord(rec, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(rec || {})) {
    if (k === "attributes") continue;
    const key = prefix + k;
    if (isChildList(v)) {
      out[key] = { child: true, name: k, total: v.totalSize, done: v.done !== false && !v.nextRecordsUrl, rows: v.records.map((r) => flattenRecord(r)) };
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      if (v.attributes) flattenRecord(v, key + ".", out);
      else out[key] = compoundText(v);
    } else if (Array.isArray(v)) {
      out[key] = v.map((x) => (x && typeof x === "object" ? compoundText(x) : String(x))).join("; ");
    } else {
      out[key] = v;
    }
  }
  return out;
}

/** An empty result for `soql`: rows are flat objects, `keys` is every column name seen in the data, in order of first sight. */
export function newResult(soql) {
  return { items: selectItems(soql), rows: [], keys: [], seen: new Set(), total: null, countOnly: false, colCache: null };
}

/** Add the records of one page. Returns how many rows were added. */
export function addRecords(res, records) {
  for (const r of records) {
    const row = flattenRecord(r);
    for (const k of Object.keys(row)) {
      if (!res.seen.has(k)) { res.seen.add(k); res.keys.push(k); res.colCache = null; }
    }
    res.rows.push(row);
  }
  return records.length;
}

/** For `SELECT COUNT() FROM ...`: Salesforce sends no rows, only the number. Makes the one-row, one-column answer. */
export function addCountAnswer(res, totalSize) {
  res.countOnly = true;
  res.keys = ["COUNT()"];
  res.seen = new Set(res.keys);
  res.rows = [{ "COUNT()": totalSize }];
  res.colCache = null;
}

/**
 * The columns, in the order of the query: [{key, label, title}]. `key` is the name the rows use. A related field is its own
 * column (`Owner.Name`); an aggregate shows its alias (`expr0`... when it has none, with the expression as `title`); a child list
 * is one column named after the relationship. Columns from FIELDS(...) or TYPEOF, and anything the data has that the query text
 * does not explain, sit where the query asked for them (or at the end). Without a readable select list the order of the data is used.
 */
export function columnsOf(res) {
  if (res.colCache) return res.colCache;
  const lower = new Map();
  for (const k of res.keys) if (!lower.has(k.toLowerCase())) lower.set(k.toLowerCase(), k);
  const claimed = new Set();
  const cols = [];
  let wildAt = -1;
  const take = (key, label, title, kind) => {
    const real = lower.get(key.toLowerCase()) || key;
    if (claimed.has(real)) return;
    claimed.add(real);
    // a related record that is empty in a row (Owner: null) is not a column of its own; Owner.Name is
    for (let dot = key.indexOf("."); dot > 0; dot = key.indexOf(".", dot + 1)) {
      const pre = lower.get(key.slice(0, dot).toLowerCase());
      if (pre) claimed.add(pre);
    }
    cols.push({ key: real, label: label || real, title: title || "", kind });
  };
  for (const it of res.items) {
    if (it.kind === "count") take("COUNT()", "COUNT()", "", "aggregate");
    else if (it.kind === "wild") { if (wildAt < 0) wildAt = cols.length; }
    else if (it.kind === "field") {
      const key = it.alias && lower.has(it.alias.toLowerCase()) ? it.alias : it.path;
      take(key, "", "", "field");
    } else if (it.kind === "wrapped") {
      if (lower.has(it.path.toLowerCase())) take(it.path, it.expr, "", "field");
      else if (lower.has(it.expr.toLowerCase())) take(it.expr, it.expr, "", "field");
      else if (wildAt < 0) wildAt = cols.length;
    } else if (it.kind === "child") {
      if (it.name) take(it.name, "", "", "child");
    } else if (it.kind === "aggregate") {
      const key = it.alias || `expr${it.index}`;
      take(key, key, it.expr, "aggregate");
    }
  }
  const rest = res.keys.filter((k) => !claimed.has(k));
  const restCols = rest.map((k) => ({ key: k, label: k, title: "", kind: "field" }));
  if (wildAt < 0) cols.push(...restCols);
  else cols.splice(wildAt, 0, ...restCols);
  // a column with child cells in the data is a child column even if the query text was not understood
  for (const c of cols) if (c.kind !== "child" && res.rows.length && res.rows.some((r) => r[c.key]?.child)) c.kind = "child";
  res.colCache = cols;
  return cols;
}

// ---------- cell text ----------

/** The text of a child list cell on screen: its count, and when it was cut off, how many came with the answer. */
export function childSummary(c) {
  const total = Number.isFinite(c.total) ? c.total : c.rows.length;
  const word = (n) => (n === 1 ? "record" : "records");
  if (!c.done && c.rows.length < total) return `${total.toLocaleString("en-US")} ${word(total)} (cut off: ${c.rows.length.toLocaleString("en-US")} shown, the rest was not sent)`;
  return `${total.toLocaleString("en-US")} ${word(total)}`;
}

/** The text of one cell on screen. Empty values are blank, never "null". */
export function cellText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return v.child ? childSummary(v) : "";
  return String(v);
}

/** The text of one cell for a file or for pasting: a child list is one cell with one line per child record,
 *  written Field=value; Field=value, and a last line saying how many were left out when it was cut off. */
export function childLines(c) {
  const lines = c.rows.map((r) => Object.entries(r).map(([k, v]) => [k, typeof v === "object" && v ? childSummary(v) : v === null || v === undefined ? "" : String(v)]).filter(([, t]) => t !== "").map(([k, t]) => `${k}=${t}`).join("; "));
  const total = Number.isFinite(c.total) ? c.total : c.rows.length;
  if (!c.done && c.rows.length < total) lines.push(`(cut off: ${c.rows.length} of ${total} records, the rest was not sent)`);
  return lines.join("\n");
}

/** A cell for CSV or Excel text. Numbers stay numbers (so a negative number is not made safe as if it were text). */
export function cellExport(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "object") return v.child ? childLines(v) : "";
  return String(v);
}

/** The header and rows for a file or for pasting: `indices` are the rows to include (in order), `cols` the columns. */
export function exportRows(res, cols, indices) {
  return [cols.map((c) => c.label), ...indices.map((i) => cols.map((c) => cellExport(res.rows[i][c.key])))];
}

/** Tab-separated text for pasting into Excel. A cell with a tab, a quote or a line break is quoted, and a text cell that
 *  starts with = + - @ (or a tab or CR) gets a leading ' exactly as shared/csv.js does for a CSV, so Excel does not run it. */
export function toTsv(rows) {
  const esc = (v) => {
    let s = String(v ?? "");
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /["\t\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(esc).join("\t")).join("\r\n") + "\r\n";
}

// ---------- links, sorting, filtering ----------

const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** The address of a record for a cell that holds an Id, or "". Only columns that can hold an Id (named Id, ending in Id,
 *  or a custom field) and values that look like one (15 or 18 characters, with a digit) are linked. `host` is the org's page host. */
export function recordLink(host, columnKey, value) {
  if (!host || typeof value !== "string" || !RECORD_ID.test(value) || !/[0-9]/.test(value)) return "";
  const last = String(columnKey).split(".").pop();
  if (!(last === "Id" || /[a-z]Id$/.test(last) || /__c$/.test(last))) return "";
  return `https://${host}/${value}`;
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const sortKey = (v) => (v === null || v === undefined || v === "" ? { blank: true } : typeof v === "object" ? (v.child ? { n: v.total ?? v.rows.length } : { blank: true }) : typeof v === "number" ? { n: v } : typeof v === "boolean" ? { s: v ? "true" : "false" } : { s: String(v) });

/** The row numbers in `indices` ordered by column `key`, `dir` "asc" or "desc". Blank cells are always last. The sort is
 *  stable. Numbers compare as numbers (and come before text); text compares in a natural way (item 2 before item 10). */
export function sortIndices(res, indices, key, dir) {
  const sign = dir === "desc" ? -1 : 1;
  const keyed = indices.map((i, pos) => ({ i, pos, k: sortKey(res.rows[i][key]) }));
  keyed.sort((a, b) => {
    if (a.k.blank || b.k.blank) return a.k.blank === b.k.blank ? a.pos - b.pos : a.k.blank ? 1 : -1;
    let c;
    if (a.k.n !== undefined && b.k.n !== undefined) c = a.k.n - b.k.n;
    else if (a.k.n !== undefined) c = -1;
    else if (b.k.n !== undefined) c = 1;
    else c = collator.compare(a.k.s, b.k.s);
    return c === 0 ? a.pos - b.pos : c * sign;
  });
  return keyed.map((x) => x.i);
}

/** The next sort for a click on a heading: ascending, then descending, then the order Salesforce sent. */
export function nextSort(current, key) {
  if (!current || current.key !== key) return { key, dir: "asc" };
  if (current.dir === "asc") return { key, dir: "desc" };
  return null;
}

/** The row numbers whose text contains every word of `text` (not case sensitive). `cache` holds the lower-case row texts. */
export function filterIndices(res, cols, text, cache = new Map()) {
  const words = String(text || "").toLowerCase().split(/\s+/).filter(Boolean);
  const all = res.rows.map((_, i) => i);
  if (!words.length) return all;
  return all.filter((i) => {
    let t = cache.get(i);
    if (t === undefined) {
      t = cols.map((c) => cellText(res.rows[i][c.key])).join("\u0001").toLowerCase();
      cache.set(i, t);
    }
    return words.every((w) => t.includes(w));
  });
}

/** Column widths in characters from the header and a sample of rows (so the table does not change width while it scrolls). */
export function columnWidths(res, cols, sample = 200) {
  return cols.map((c) => {
    let w = Math.min(String(c.label).length + 3, 40);
    for (let i = 0; i < Math.min(sample, res.rows.length); i++) w = Math.max(w, Math.min(cellText(res.rows[i][c.key]).length, 40));
    return Math.max(8, w);
  });
}

// ---------- the status line ----------

const nf = (n) => Number(n).toLocaleString("en-US");

/** "Reading... 4,000 of 18,125 rows" */
export function progressText(read, total) {
  return Number.isFinite(total) ? `Reading... ${nf(read)} of ${nf(total)} rows` : `Reading... ${nf(read)} rows`;
}

/** The line above the table. Says "Showing X of Y" whenever not everything was read. `status`: complete, paused, stopped, failed, ceiling. */
export function statusLine({ read, total, status, shownRows, filtered }) {
  const parts = [];
  const complete = status === "complete";
  if (!complete) {
    parts.push(Number.isFinite(total) ? `Showing ${nf(read)} of ${nf(total)} rows` : `Showing ${nf(read)} rows (the total is not known)`);
    parts.push(
      status === "paused" ? "reading is paused; use Read more for the next rows"
      : status === "stopped" ? "you pressed Stop, so the rest was not read"
      : status === "ceiling" ? `this page holds at most ${nf(MAX_ROWS)} rows, so the rest was not read; narrow the query with WHERE or LIMIT`
      : status === "failed" ? "reading failed part way, so the rest was not read"
      : "the rest was not read");
  } else {
    parts.push(read === 1 ? "1 row" : `${nf(read)} rows`);
  }
  let line = parts.length > 1 ? `${parts[0]} (${parts[1]}).` : `${parts[0]}.`;
  if (filtered) line += ` ${nf(shownRows)} of the ${nf(read)} rows read match the filter.`;
  return line;
}

/**
 * Did the read end with fewer rows than Salesforce announced? Only an answer that ended on its own (status "complete") is
 * checked, and only for a plain list of records. Not checked, because the two numbers legitimately differ there: COUNT(),
 * aggregates and GROUP BY (the total counts groups or is the number itself), OFFSET (the total is not the rows after the
 * skipped ones). A pause, Stop, a failure and the 200,000 ceiling already say "Showing X of Y". More rows than the total is
 * never a warning. Returns null, or {read, total, missing, line, warning}.
 */
export function shortRead({ read, total, status, soql, items }) {
  if (status !== "complete" || !Number.isFinite(total) || !Number.isFinite(read) || read >= total) return null;
  if ((items || []).some((it) => it.kind === "count" || it.kind === "aggregate")) return null;
  const words = tokenize(String(soql || "")).filter((t) => t.type === "word").map((t) => t.text.toUpperCase());
  if (words.includes("OFFSET") || (words.includes("GROUP") && words.includes("BY"))) return null;
  const missing = total - read;
  return {
    read, total, missing,
    line: `${nf(read)} ${read === 1 ? "row" : "rows"} read, but Salesforce says there ${total === 1 ? "is" : "are"} ${nf(total)}.`,
    warning: `Salesforce announced ${nf(total)} rows but sent ${nf(read)}. ${nf(missing)} ${missing === 1 ? "is" : "are"} missing, and the page cannot tell which. Try splitting the query into smaller parts, for example with a WHERE on the date or the first letters of a name. A download or copy holds only the ${nf(read)} rows read.`,
  };
}

/** The columns that can go to the Import or update records page: not a related record's field (Owner.Name), not `attributes`, not a child list. */
export function handoverColumns(res, cols) {
  return cols.filter((c) => !c.key.includes(".") && c.key !== "attributes" && !res.rows.some((r) => r[c.key] && typeof r[c.key] === "object"));
}

/** What the query page knows about the result, for shared/records-handover.js's handoverCheck: the one plain object, whether an Id column is there, whether
 *  the result is made of aggregates, and how many rows are shown. */
export function handoverFacts({ soql, tooling, res, cols, shownRows }) {
  const items = res ? res.items : [];
  return {
    tooling: !!tooling, object: queryObject(soql || ""), hasId: !!res && cols.some((c) => c.key === "Id") && !res.countOnly,
    hasAggregate: !!res && (res.countOnly || items.some((i) => i.kind === "count" || i.kind === "aggregate")), rowCount: shownRows,
  };
}

/** The header and rows to hand over: the rows shown now (`indices`, after the filter and sort) in the columns that can go. Plain text cells. */
export function handoverRows(res, cols, indices) {
  const use = handoverColumns(res, cols);
  return { header: use.map((c) => c.key), rows: indices.map((i) => use.map((c) => String(cellExport(res.rows[i][c.key])))) };
}

/** "1 row" / "4,000 rows". */
export function rowsText(n) {
  return `${nf(n)} ${n === 1 ? "row" : "rows"}`;
}

/** Is this result not the whole answer? Any status but "complete" (paused, stopped, failed, ceiling) or a shortfall (`short` from shortRead). */
export function isIncomplete(status, short) {
  return status !== "complete" || !!short;
}

/** The file name of a CSV download: query-YYYYMMDD-HHMM.csv, or query-YYYYMMDD-HHMM-not-all.csv for an incomplete result. */
export function csvFileName(date, incomplete = false) {
  const p = (n) => String(n).padStart(2, "0");
  return `query-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${incomplete ? "-not-all" : ""}.csv`;
}

/** The sentence added to "Downloaded..." and "Copied..." for an incomplete result ("" for a whole one). */
export function incompleteNote({ status, read, total, short }) {
  if (!isIncomplete(status, short)) return "";
  if (short) return ` Not complete: Salesforce announced ${nf(short.total)} rows but sent ${nf(short.read)}.`;
  return Number.isFinite(total) ? ` Not complete: only ${nf(read)} of ${nf(total)} rows were read.` : ` Not complete: only ${nf(read)} ${read === 1 ? "row was" : "rows were"} read, and the total is not known.`;
}

/** What a remembered query says about its rows: "4,000 rows read", or "4,000 rows read, not all". "" when the count is unknown. */
export function historyRowsText(e) {
  if (e.rows === null || e.rows === undefined) return "";
  return `${nf(e.rows)} ${e.rows === 1 ? "row" : "rows"} read${e.incomplete ? ", not all" : ""}`;
}

/** The note about the API version a read used. `failed`: the list of versions could not be read, so the default was used. */
export function versionNote(version, failed) {
  return failed
    ? { warn: true, text: `The page could not find the newest version of the Salesforce API, so it used version ${version}. Rows about newer features may be missing.` }
    : { warn: false, text: `Read with Salesforce API version ${version}.` };
}

/** True when the highlighted suggestion is what was typed already (not case sensitive), so Enter should be an ordinary new line. */
export function suggestionIsTyped(item, partial) {
  if (!item || !partial) return false;
  return String(item.insert ?? item.name).toLowerCase() === String(partial).toLowerCase();
}

// ---------- suggestions while typing ----------

const NO_SUGGEST_AFTER = new Set(["LIMIT", "OFFSET", "USING", "SCOPE", "WITH", "WHEN", "ELSE", "LIKE", "INCLUDES", "EXCLUDES", "AS", "ALL", "ROWS", "NULLS", "FOR"]);

/**
 * What to suggest at the cursor: {kind, partial, start, path, chain} or {kind: "none"}.
 * - kind "object": the word after FROM (object names; or, for a subquery in the select list, child relationship names: `via: "child"`).
 * - kind "field": a field name; `path` is the relationships typed before the word (`["Owner"]` for `Owner.Na`), `chain` the
 *   FROM names of the queries around the cursor, outermost first (each `{name, via}`; `via` "child" for a subquery in the
 *   select list, whose FROM names a relationship of the query around it, and "object" otherwise). The last entry is the query
 *   the cursor is in.
 * `partial` is the word being typed and `start` where it begins. Nothing is suggested in quotes, comments, after a comparison
 * sign or after words such as LIMIT.
 */
export function suggestionContext(text, cursor) {
  const s = String(text ?? "");
  const none = { kind: "none" };
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > s.length) return none;
  const toks = tokenize(s);
  for (const t of toks) {
    if (t.type === "string" && t.start < cursor && (cursor < t.end || !t.closed)) return none;
    if (t.type === "comment" && t.start < cursor && (t.block ? cursor < t.end || !t.closed : cursor <= t.end)) return none;
  }
  let a = cursor;
  while (a > 0 && /[A-Za-z0-9_.]/.test(s[a - 1])) a--;
  const chunk = s.slice(a, cursor);
  const segs = chunk.split(".");
  const partial = segs.pop();
  if (!segs.every((x) => OBJECT_NAME.test(x)) || !(partial === "" || OBJECT_NAME.test(partial))) return none;
  const start = cursor - partial.length;
  const before = toks.filter((t) => t.type !== "comment" && t.end <= a);
  const prev = before[before.length - 1];
  const upper = (t) => (t && t.type === "word" ? t.text.toUpperCase() : "");
  if (prev && prev.type === "other" && "=<>!".includes(prev.text)) return none;
  if (prev && prev.type === "word" && NO_SUGGEST_AFTER.has(upper(prev))) return none;
  if (prev && prev.type === "other" && prev.text === "(" && ["IN", "INCLUDES", "EXCLUDES"].includes(upper(before[before.length - 2]))) return none;
  if (prev && (prev.type === "number" || prev.type === "string") && !segs.length && partial === "") return none;

  // the queries around the cursor: a "(" followed by SELECT opens one
  const sig = toks.filter((t) => t.type !== "comment");
  const scopes = [{ start: -1, end: Infinity, depth: 0, from: null, fromAt: -1, parent: null }];
  const stack = [];
  const parens = [];
  sig.forEach((t, idx) => {
    if (t.type === "other" && t.text === "(") {
      const isSub = upper(sig[idx + 1]) === "SELECT";
      parens.push(isSub ? scopes.length : -1);
      if (isSub) {
        const parent = stack.length ? stack[stack.length - 1] : 0;
        scopes.push({ start: t.start, end: Infinity, depth: parens.length, from: null, fromAt: -1, parent });
        stack.push(scopes.length - 1);
      }
    } else if (t.type === "other" && t.text === ")") {
      const sc = parens.pop();
      if (sc !== undefined && sc >= 0) { scopes[sc].end = t.start; stack.pop(); }
    } else if (upper(t) === "FROM") {
      const cur = stack.length ? stack[stack.length - 1] : 0;
      if (scopes[cur].from === null) {
        const n = sig[idx + 1];
        scopes[cur].from = n && n.type === "word" ? n.text : "";
        scopes[cur].fromAt = t.start;
        scopes[cur].nameAt = n && n.type === "word" ? n.start : -1;
      }
    }
  });
  // the innermost scope that holds the start of the word
  let at = 0;
  for (let i = 1; i < scopes.length; i++) if (scopes[i].start < start && start <= scopes[i].end) at = i;
  const chainIdx = [];
  for (let k = at; k !== null; k = scopes[k].parent) { chainIdx.unshift(k); if (k === 0) break; }
  const chain = chainIdx.map((k) => {
    const sc = scopes[k];
    const outer = sc.parent === null ? null : scopes[sc.parent];
    // a subquery before the FROM of the query around it is a child list; one after it (a semi-join) names an object
    const via = k === 0 || !outer || outer.fromAt < 0 || sc.start < outer.fromAt ? (k === 0 ? "object" : "child") : "object";
    return { name: sc.from || "", via };
  });
  const cur = scopes[at];
  if (upper(prev) === "FROM" && !segs.length) return { kind: "object", via: chain[chain.length - 1].via, partial, start, path: [], chain };
  return { kind: "field", partial, start, path: segs, chain };
}

/** Rank and cut a list of {name, label, ...} by what was typed: names that start with it first, then labels that start with it,
 *  then names and labels that contain it. Not case sensitive. */
export function filterSuggestions(items, partial, limit = MAX_SUGGESTIONS) {
  const p = String(partial || "").toLowerCase();
  const out = [];
  for (const it of items) {
    const n = it.name.toLowerCase();
    const l = String(it.label || "").toLowerCase();
    let rank = -1;
    if (!p) rank = 0;
    else if (n.startsWith(p)) rank = 0;
    else if (l.startsWith(p)) rank = 1;
    else if (n.includes(p)) rank = 2;
    else if (l.includes(p)) rank = 3;
    if (rank >= 0) out.push({ it, rank });
  }
  out.sort((x, y) => x.rank - y.rank || x.it.name.localeCompare(y.it.name));
  return out.slice(0, limit).map((x) => x.it);
}

/** Field suggestions from a describe result's fields: each field, plus one entry for each related record (`Owner` for `OwnerId`,
 *  which continues with a dot). `FIELDS(...)` entries are added to the select list of an ordinary query. */
export function fieldSuggestions(fields, { withFieldsFunction = false } = {}) {
  const out = [];
  for (const f of fields || []) {
    out.push({ name: f.name, insert: f.name, label: f.label || "", type: f.type || "" });
    if (f.relationshipName && Array.isArray(f.referenceTo) && f.referenceTo.length) {
      out.push({ name: f.relationshipName, insert: `${f.relationshipName}.`, label: `Related ${f.referenceTo.join(" or ")}`, type: "relationship", related: true });
    }
  }
  if (withFieldsFunction) for (const k of ["ALL", "STANDARD", "CUSTOM"]) out.push({ name: `FIELDS(${k})`, insert: `FIELDS(${k})`, label: k === "ALL" ? "Every field (needs LIMIT 200 or less)" : k === "STANDARD" ? "All standard fields" : "All custom fields (needs LIMIT 200 or less)", type: "function" });
  return out;
}

/** The text after accepting a suggestion: the typed word is replaced, the rest is kept. Returns {text, cursor}. */
export function applySuggestion(text, ctx, cursor, item) {
  const s = String(text);
  const insert = item.insert ?? item.name;
  return { text: s.slice(0, ctx.start) + insert + s.slice(cursor), cursor: ctx.start + insert.length };
}

// ---------- a wrong name: the nearest names ----------

function distance(a, b) {
  // optimal string alignment: a swap of two neighbouring letters counts as one step
  const n = a.length;
  const m = b.length;
  const d = Array.from({ length: n + 1 }, (_, i) => [i, ...new Array(m).fill(0)]);
  for (let j = 0; j <= m; j++) d[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[n][m];
}

/** Up to `max` names from `candidates` that are close to `name` (a missing __c, a typo, a swapped letter), best first. */
export function nearMatches(name, candidates, max = 3) {
  const w = String(name || "").toLowerCase();
  if (!w) return [];
  const scored = [];
  const seen = new Set();
  for (const c of candidates || []) {
    if (typeof c !== "string" || seen.has(c)) continue;
    seen.add(c);
    const x = c.toLowerCase();
    let score = -1;
    if (x === w) score = 0;
    else if (x === `${w}__c` || `${x}` === `${w.replace(/__c$/, "")}`) score = 1;
    else {
      const dist = distance(w, x);
      const allowed = Math.max(1, Math.floor(Math.max(w.length, 3) / 3));
      if (dist <= allowed) score = 2 + dist;
      else if (w.length >= 3 && x.startsWith(w)) score = 6;
    }
    if (score >= 0) scored.push({ c, score });
  }
  scored.sort((a, b) => a.score - b.score || a.c.length - b.c.length || a.c.localeCompare(b.c));
  return scored.slice(0, max).map((x) => x.c);
}

// ---------- Salesforce's errors in plain words ----------

/** The query's line `row` and a line of spaces ending in ^ under column `col`, for showing where Salesforce found the problem. */
export function markPosition(text, row, col) {
  const lines = String(text ?? "").split("\n");
  if (!Number.isInteger(row) || row < 1 || row > lines.length || !Number.isInteger(col) || col < 1) return null;
  const line = lines[row - 1].replace(/\r$/, "").replace(/\t/g, " ");
  return { row, col, line, caret: `${" ".repeat(col - 1)}^` };
}

const LIMIT_TEXT = "Salesforce could not run the query. Check your connection and try again.";

/**
 * A failed request in plain words: {message, raw, pos, near, kind}. `raw` is Salesforce's own text (for a folded "Technical
 * details"); `pos` is {row, col} when Salesforce says where; `near` is {kind: "field"|"object", name, entity} when a name was
 * wrong (the page then looks for close names). `queryText` is what was sent, to mark the place.
 */
export function explainError(err, queryText = "") {
  const raw = String(err?.detail || err?.message || err || "");
  const msg = String(err?.message || raw);
  const code = String(err?.errorCode || "");
  const status = err?.status;
  const res = { message: "", raw, pos: null, near: null, kind: "other", mark: null };
  const posM = /ERROR at Row:(\d+):Column:(\d+)/.exec(msg);
  if (posM) {
    res.pos = { row: Number(posM[1]), col: Number(posM[2]) };
    res.mark = markPosition(queryText, res.pos.row, res.pos.col);
  }
  // Salesforce's own sentence: what follows the "ERROR at Row..." line, else the message without its echo of the query
  const sentence = (posM ? msg.slice(posM.index + posM[0].length) : msg).replace(/^[\s:]+/, "").replace(/^[A-Z_]+:\s*/, "").trim();
  if (status === 401) { res.message = err.message; res.kind = "session"; return res; }
  if (/REQUEST_LIMIT_EXCEEDED/i.test(`${code} ${msg}`)) { res.kind = "limit"; res.message = "Salesforce turned this request away because the org has used up its daily API request limit. This is not a mistake in the query. Try again later, or ask your Salesforce admin to check API usage."; return res; }
  if (status === undefined && (err instanceof TypeError || /Failed to fetch|NetworkError|network/i.test(raw))) { res.kind = "network"; res.message = LIMIT_TEXT; return res; }
  if (/INVALID_QUERY_LOCATOR/i.test(`${code} ${msg}`)) { res.kind = "locator"; res.message = "Salesforce no longer holds the place where this reading stopped (it keeps it for a limited time). The rows already read are kept. Run the query again to read the rest."; return res; }
  if (/API_DISABLED_FOR_ORG|API_CURRENTLY_DISABLED/i.test(`${code} ${msg}`)) { res.kind = "api"; res.message = "This org or your user is not allowed to use the API. You need the permission \"API Enabled\". Ask your Salesforce administrator."; return res; }
  const column = /No such column '([^']+)' on (?:entity|sobject of type) '?([A-Za-z0-9_]+)'?/i.exec(msg);
  if (column) {
    res.kind = "field";
    res.near = { kind: "field", name: column[1], entity: column[2] };
    res.message = `Salesforce does not know a field called "${column[1]}" on ${column[2]}. Check the spelling; a custom field ends in __c, and a related record is written with a dot (Owner.Name).`;
    return res;
  }
  const type = /sObject type '([^']+)' is not supported/i.exec(msg);
  if (type) {
    res.kind = "object";
    res.near = { kind: "object", name: type[1], entity: "" };
    res.message = `Salesforce does not have an object called "${type[1]}", or you cannot see it. Check the spelling; a custom object ends in __c. Objects such as ApexClass belong to "Setup data (Tooling API)".`;
    return res;
  }
  if (/FIELDS\(/i.test(msg) || (/FIELDS/i.test(sentence) && /LIMIT/i.test(sentence))) {
    res.kind = "fields";
    res.message = "FIELDS(ALL) and FIELDS(CUSTOM) need a LIMIT of 200 or less (FIELDS(STANDARD) does not). Add for example LIMIT 200 at the end of the query.";
    return res;
  }
  const token = /unexpected token: '?([^'\n]*)'?/i.exec(sentence);
  if (token) {
    res.kind = "syntax";
    res.message = /EOF/i.test(token[1]) ? "The query ends too early: something is missing at the end (for example the object after FROM, or a value after a comparison)." : `Salesforce did not expect "${token[1]}" at this place. Check the words around it.`;
    return res;
  }
  if (/QUERY_TIMEOUT|timeout|timed out/i.test(`${code} ${msg}`)) { res.kind = "timeout"; res.message = "The query took too long and Salesforce stopped it. Add a WHERE or a LIMIT, or ask for fewer fields."; return res; }
  if (/EXCEEDED_ID_LIMIT|too many/i.test(`${code} ${msg}`) && /id/i.test(msg)) { res.kind = "limit-ids"; res.message = "The query lists too many Ids. Use a smaller list, or a subquery."; return res; }
  if (status === 403 || /INSUFFICIENT_ACCESS|NO_ACCESS/i.test(code)) { res.kind = "access"; res.message = "Salesforce did not let you read this. You may lack access to the object or field, or the permission \"API Enabled\". Ask your Salesforce administrator."; return res; }
  if (status === 404) { res.kind = "notfound"; res.message = "Salesforce could not find what this query asked for. Check the object name, and whether it belongs to \"Setup data (Tooling API)\"."; return res; }
  const first = (sentence.split("\n").find((l) => l.trim()) || sentence).trim();
  res.message = first ? `Salesforce refused the query: ${first.length > 400 ? first.slice(0, 400) + "..." : first}` : "Salesforce refused the query. Open Technical details for its message.";
  return res;
}

/** The sentence about close names for an explained error: "Did you mean Name?" or "". */
export function didYouMean(names) {
  if (!names || !names.length) return "";
  return names.length === 1 ? `Did you mean ${names[0]}?` : `Did you mean ${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}?`;
}

/** Replace the wrong name Salesforce pointed at (row and column) with `name`; null when the text no longer matches there. */
export function fixName(text, pos, wrong, name) {
  if (!pos) return null;
  const at = offsetOf(text, pos.row, pos.col);
  if (at < 0) return null;
  // Salesforce points at the start of the dotted field or at the name itself; find the wrong word from there
  const m = new RegExp(`${wrong.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_])`, "i").exec(text.slice(at, at + wrong.length + 60));
  if (!m) return null;
  const from = at + m.index;
  return { text: text.slice(0, from) + name + text.slice(from + wrong.length), cursor: from + name.length };
}

// ---------- queries run in this page session ----------

/** Add a run to the list (newest first), without repeats and at most `max`. Pure: returns a new list. */
export function rememberQuery(list, { soql, tooling, rows, incomplete = false }, max = MAX_HISTORY) {
  const norm = (q) => String(q).replace(/\s+/g, " ").trim();
  const key = `${tooling ? "t" : "d"}|${norm(soql)}`;
  const rest = list.filter((e) => `${e.tooling ? "t" : "d"}|${norm(e.soql)}` !== key);
  return [{ soql, tooling: !!tooling, rows: Number.isFinite(rows) ? rows : null, incomplete: !!incomplete }, ...rest].slice(0, max);
}

/** One line of a remembered query for a list: its first characters on one line. */
export function historyLabel(e, width = 110) {
  const one = String(e.soql).replace(/\s+/g, " ").trim();
  return one.length > width ? one.slice(0, width - 1) + "…" : one;
}

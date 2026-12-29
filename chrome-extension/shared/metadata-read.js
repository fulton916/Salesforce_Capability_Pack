// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The pack's one read through Salesforce's Metadata API (SOAP `readMetadata`).
//
// Why it exists: some settings, such as sharing rules, can only be read through the Metadata API. The call changes
// nothing in the org, but it is a POST, so it is fenced tightly:
//   - `readMetadata` below is the ONLY code in the extension that sets a request method other than GET
//     (tests scan every source file for this);
//   - only the types in METADATA_TYPES can be asked for (three today: SharingRules, AssignmentRules and EscalationRules), and only names that are plain
//     API names (letters, digits, underscore), at most MAX_NAMES per call;
//   - the request is built here from a fixed template; the type and names are checked first and XML-escaped, and the session
//     id is escaped too. No other path, method or body can be sent through it;
//   - in the local dev server (api.metaBase is set) it is a plain GET to the server's own narrow route, which builds the request itself.
// The session id stays in memory (never stored). The answer is parsed here in plain JS (no DOMParser), so it also runs in
// Node tests. Text from the org is only ever shown as text.
//
// To allow another type later, add it to METADATA_TYPES, here and in
// dev/dev_server.py, and add a test.

export const METADATA_TYPES = Object.freeze(["SharingRules", "AssignmentRules", "EscalationRules"]);
export const MAX_NAMES = 10;
export const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
const MAX_ANSWER = 8_000_000; // characters; a longer answer is refused rather than parsed
const MAX_DEPTH = 40;

export class MetadataReadError extends Error {
  /** `reason` is short and plain, for "... could not be read (<reason>)". */
  constructor(reason, { code = "", status } = {}) {
    super(reason);
    this.reason = reason;
    this.code = code;
    this.status = status;
  }
}

export const xmlEscape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));

/** The request body for one read. The only place a request body is built. Exported for tests. */
export function metadataEnvelope(sessionId, type, fullNames) {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata">' +
    `<env:Header><SessionHeader><sessionId>${xmlEscape(sessionId)}</sessionId></SessionHeader></env:Header>` +
    `<env:Body><readMetadata><type>${xmlEscape(type)}</type>${fullNames.map((n) => `<fullNames>${xmlEscape(n)}</fullNames>`).join("")}</readMetadata></env:Body>` +
    "</env:Envelope>"
  );
}

/** Check the type and names. Throws MetadataReadError (before any request is made). */
export function checkMetadataRequest(type, fullNames) {
  if (!METADATA_TYPES.includes(type)) throw new MetadataReadError(`the type ${String(type).slice(0, 40)} is not one this extension reads`, { code: "NOT_ALLOWED" });
  if (!Array.isArray(fullNames) || !fullNames.length) throw new MetadataReadError("no names were given", { code: "NOT_ALLOWED" });
  if (fullNames.length > MAX_NAMES) throw new MetadataReadError(`more than ${MAX_NAMES} names in one read`, { code: "NOT_ALLOWED" });
  for (const n of fullNames) {
    if (typeof n !== "string" || !NAME_PATTERN.test(n) || n.length > 80) throw new MetadataReadError("a name is not a plain API name", { code: "NOT_ALLOWED" });
  }
}

/** Read metadata of an allow-listed type. Resolves to the parsed answer: the list of `records` nodes ({name, attrs, children, text}).
 *  Throws MetadataReadError with a short plain reason (no permission, session ended, SOAP fault, bad answer). */
export async function readMetadata(api, type, fullNames) {
  checkMetadataRequest(type, fullNames);
  let res;
  api.calls = (api.calls || 0) + 1;
  try {
    if (api.metaBase) {
      // Local dev server: it holds the login and makes the request itself. A plain GET.
      const url = `${api.metaBase}/read?type=${encodeURIComponent(type)}&names=${encodeURIComponent(fullNames.join(","))}`;
      res = await api.fetch(url, { headers: { Accept: "text/xml" } });
    } else {
      res = await api.fetch(`${api.base}/services/Soap/m/${api.apiVersion}`, {
        method: "POST",
        redirect: "error", // the body carries the session id: never send it on to another address
        headers: { "Content-Type": "text/xml", SOAPAction: '""' },
        body: metadataEnvelope(api.sessionId, type, fullNames),
      });
    }
  } catch (e) {
    throw new MetadataReadError(`no answer from Salesforce: ${String(e?.message || e).slice(0, 80)}`);
  }
  const text = await res.text();
  return parseMetadataAnswer(text, res.status);
}

/** Turn the text of an answer into the `records` nodes, or throw MetadataReadError. Exported for tests. */
export function parseMetadataAnswer(text, status) {
  if (typeof text !== "string" || text.length > MAX_ANSWER) throw new MetadataReadError("the answer was too long to read", { status });
  let root;
  try {
    root = parseXml(text);
  } catch {
    // A dev server or proxy may answer in JSON; a session that ended answers in HTML or text.
    let msg = "";
    try { const j = JSON.parse(text); msg = (Array.isArray(j) ? j[0] : j)?.message || ""; } catch { /* not JSON */ }
    if (status === 401) throw new MetadataReadError("your Salesforce session has ended; reload the Salesforce tab", { code: "INVALID_SESSION_ID", status });
    throw new MetadataReadError(msg ? msg.slice(0, 120) : `an answer that could not be read${status ? ` (HTTP ${status})` : ""}`, { status });
  }
  const fault = find(root, "Fault");
  if (fault) {
    const code = (text1(find(fault, "faultcode")) || "").replace(/^.*:/, "");
    const str = (text1(find(fault, "faultstring")) || "").replace(/^[A-Z_]+:\s*/, "").replace(/\s+/g, " ").trim();
    throw new MetadataReadError(faultReason(code, str), { code, status });
  }
  const resp = find(root, "readMetadataResponse");
  if (!resp) throw new MetadataReadError(`an answer in an unexpected shape${status ? ` (HTTP ${status})` : ""}`, { status });
  const out = [];
  for (const result of resp.children.filter((c) => c.name === "result")) {
    for (const rec of result.children.filter((c) => c.name === "records")) {
      if (rec.attrs["xsi:nil"] === "true" || rec.attrs.nil === "true") continue; // asked for a name that does not exist
      out.push(rec);
    }
  }
  return out;
}

function faultReason(code, str) {
  switch (code) {
    case "INSUFFICIENT_ACCESS": case "API_DISABLED_FOR_ORG": case "API_CURRENT_USER_API_DISABLED": case "API_DISABLED_FOR_USER":
      return `your user does not have the permission to read this through the Metadata API${str ? `: ${str.slice(0, 80)}` : ""}`;
    case "INVALID_SESSION_ID":
      return "your Salesforce session has ended; reload the Salesforce tab";
    default:
      return `${code ? `${code}: ` : ""}${str.slice(0, 100) || "Salesforce refused the request"}`;
  }
}

// ---------- a small tolerant XML reader ----------

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, e) ? ENTITIES[e] : m;
  });
}

/** Parse XML text into {name, attrs, children, text}. Names lose their namespace prefix (`soapenv:Body` becomes `Body`; attribute
 *  names keep theirs, such as `xsi:nil`). Comments, the XML declaration and processing instructions are skipped. Throws when
 *  the text holds no element or is not balanced. No DOM is used. */
export function parseXml(text) {
  const root = { name: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1]; // CDATA
    else if (m[3] !== undefined) {
      if (m[2]) {
        if (stack.length < 2 || top.raw !== m[3]) throw new Error("not balanced");
        stack.pop();
      } else {
        const attrs = {};
        for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeEntities(a[2] ?? a[3] ?? "");
        const node = { name: m[3].replace(/^.*:/, ""), attrs, children: [], text: "" };
        Object.defineProperty(node, "raw", { value: m[3], enumerable: false });
        top.children.push(node);
        if (!m[5]) {
          if (stack.length > MAX_DEPTH) throw new Error("too deep");
          stack.push(node);
        }
      }
    } else if (m[6] !== undefined) top.text += decodeEntities(m[6]);
  }
  if (stack.length !== 1 || !root.children.length) throw new Error("no element");
  return root.children[0];
}

/** First descendant (or the node itself) with this name. */
export function find(node, name) {
  if (!node) return null;
  if (node.name === name) return node;
  for (const c of node.children) { const f = find(c, name); if (f) return f; }
  return null;
}

/** The trimmed text of a node, or "" for none. */
export function text1(node) {
  return node ? node.text.trim() : "";
}

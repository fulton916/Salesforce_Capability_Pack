// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify, or distribute this software without written permission.

// A stand-in document for loading a whole page script in a test (no browser). Not a test file.
// `wholePage(script, search, body)`: imports the page script against it (`search` is the page's address query), runs
// `body(page)`, then puts every global back. Elements asked for by "#id" (or as `.class[data-x="y"] .class`) are made on first use, as if the HTML had them.
import assert from "node:assert/strict";

class TextNode {
  constructor(t) { this.text = String(t); }
  get textContent() { return this.text; }
}

class El {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), attrs: new Map(), kids: [], on: {}, value: "", className: "", dataset: {}, checked: false, parent: null });
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === "id" || k === "value") this[k] = String(v);
    if (k === "checked") this.checked = true;
    if (k.startsWith("data-")) this.dataset[k.slice(5)] = String(v);
  }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  removeAttribute(k) { this.attrs.delete(k); }
  get hidden() { return this.attrs.has("hidden"); }
  set hidden(v) { if (v) this.attrs.set("hidden", ""); else this.attrs.delete("hidden"); }
  get disabled() { return this.attrs.has("disabled"); }
  set disabled(v) { if (v) this.attrs.set("disabled", ""); else this.attrs.delete("disabled"); }
  get open() { return this.attrs.has("open"); }
  set open(v) { if (v) this.attrs.set("open", ""); else this.attrs.delete("open"); }
  // below this element only, and only the selectors "tag" and "tag[attr]"
  querySelectorAll(sel) {
    const m = /^(\w+)(?:\[(\w+)\])?$/.exec(sel);
    assert.ok(m, `the stub does not know the selector ${sel}`);
    return walk(this).slice(1).filter((n) => n.tagName === m[1].toUpperCase() && (!m[2] || n[m[2]]));
  }
  append(...k) { for (const c of k) { const n = c instanceof El || c instanceof TextNode ? c : new TextNode(c); n.parent = this; this.kids.push(n); } }
  replaceChildren(...k) { this.kids = []; this.append(...k); }
  insertBefore(n, ref) { n.parent = this; const at = ref ? this.kids.indexOf(ref) : this.kids.length; assert.ok(at >= 0, "insertBefore: not a child"); this.kids.splice(at, 0, n); return n; }
  removeChild(n) { const at = this.kids.indexOf(n); assert.ok(at >= 0, "removeChild: not a child"); this.kids.splice(at, 1); n.parent = null; return n; }
  contains(n) { for (let at = n; at; at = at.parent) if (at === this) return true; return false; }
  get textContent() { return this.kids.map((k) => k.textContent).join(""); }
  set textContent(v) { this.kids = [new TextNode(v)]; }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  fire(t, more = {}) { for (const f of this.on[t] || []) f({ key: "", preventDefault() {}, target: this, ...more }); }
  click() { if (!this.disabled) this.fire("click"); }
  after(n) { this.next = n; }
  get nextElementSibling() { return this.next || null; }
  focus() {}
  select() {}
  remove() {}
  scrollIntoView() {}
}

export const walk = (n, out = []) => { out.push(n); if (n.kids) n.kids.forEach((k) => walk(k, out)); return out; };
export const waitFor = async (f, what = "", ms = 3000) => {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 2));
  assert.ok(f(), `waited too long ${what}`);
};

let copy = 0;

export async function wholePage(script, search, body) {
  const names = ["location", "document", "addEventListener", "chrome", "navigator", "Node"];
  const saved = Object.fromEntries(names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const ids = new Map(), copied = [];
  const $ = (sel) => { if (!ids.has(sel)) { const n = new El("div"); n.id = sel.slice(1); ids.set(sel, n); } return ids.get(sel); };
  // the two selectors the pages use: "#id tag" and "#id tag[attr]"
  const querySelectorAll = (sel) => {
    const m = /^(#[\w-]+) (\w+)(?:\[(\w+)\])?$/.exec(sel);
    return m ? walk($(m[1])).filter((n) => n.tagName === m[2].toUpperCase() && (!m[3] || n[m[3]])) : [];
  };
  put("location", { origin: "http://127.0.0.1:1", search, protocol: "test:", hostname: "" });
  put("document", { title: "", body: new El("body"), querySelector: (s) => (/^#[\w-]+$|^\.[\w-]+\[data-[\w-]+="\w+"\] \.[\w-]+$/.test(s) ? $(s) : null), querySelectorAll, getElementById: (id) => [...ids.values()].flatMap((n) => walk(n)).find((n) => n.id === id) || null, createElement: (t) => new El(t), createTextNode: (t) => new TextNode(t) });
  put("addEventListener", () => {});
  put("chrome", undefined);
  put("navigator", { userAgent: "test", language: "en-US", clipboard: { writeText: async (t) => { copied.push(t); } } });
  put("Node", El);
  $("#results").hidden = true; // as in the pages' HTML
  try {
    await import(`${script}?whole-page-${++copy}`);
    await body({ $, copied, all: (sel) => walk($(sel)) });
  } finally {
    for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the shared look: the org line (shared/org-line.js), the search box options (shared/combo.js)
// and the reason next to a disabled button (shared/button-reason.js). Called from run_tests.mjs with its `test` function.
import assert from "node:assert/strict";

// ---------- a tiny stand-in for the page ----------
class Node0 {}
class Text0 extends Node0 { constructor(t) { super(); this.text = String(t); } get textContent() { return this.text; } }
class El extends Node0 {
  constructor(tag) { super(); this.tagName = tag; this.attrs = new Map(); this.kids = []; this.on = {}; this.value = ""; this.className = ""; this.parent = null; this.disabled = false; this.hidden = false; this.focused = 0; this.selected = 0; }
  get id() { return this.attrs.get("id") ?? ""; } set id(v) { this.attrs.set("id", String(v)); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === "class") this.className = String(v); }
  removeAttribute(k) { this.attrs.delete(k); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  append(...k) { for (const c of k) { const n = c instanceof Node0 ? c : new Text0(c); if (n instanceof El) n.parent = this; this.kids.push(n); } }
  replaceChildren(...k) { this.kids = []; this.append(...k); }
  after(n) { const i = this.parent.kids.indexOf(this); n.parent = this.parent; this.parent.kids.splice(i + 1, 0, n); }
  get nextElementSibling() { const s = this.parent?.kids.filter((x) => x instanceof El) || []; return s[s.indexOf(this) + 1] ?? null; }
  get textContent() { return this.kids.map((k) => k.textContent).join(""); }
  set textContent(v) { this.kids = v === "" ? [] : [new Text0(v)]; }
  querySelectorAll() { return []; }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  fire(t, e = {}) { for (const f of this.on[t] || []) f({ key: "", preventDefault() {}, ...e }); }
  focus() { this.focused++; this.fire("focus"); }
  select() { this.selected++; }
}
const walk = (n, out = []) => { out.push(n); (n.kids || []).forEach((k) => walk(k, out)); return out; };

async function withPage(fn) {
  const saved = { document: globalThis.document, Node: globalThis.Node };
  globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => new Text0(t), getElementById: () => null };
  globalThis.Node = Node0;
  try { await fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } }
}

export async function run(test) {
  console.log("shared look");
  const { orgKind, describeOrgLine, showOrg, showDemoOrg, DEMO_TEXT } = await import("../shared/org-line.js");
  const { makeCombo, renderUser, USER_NOT_FOUND } = await import("../shared/combo.js");
  const { setDisabledReason } = await import("../shared/button-reason.js");

  await test("orgKind: sandbox, developer or trial edition, production, and not known (never the production class)", () => {
    assert.deepEqual(orgKind({ isSandbox: true }), { label: "Sandbox", cls: "sbx" });
    assert.deepEqual(orgKind({ isSandbox: false, edition: "Developer Edition" }), { label: "Developer Edition", cls: "sbx" });
    assert.deepEqual(orgKind({ isSandbox: false, edition: "Trial" }), { label: "Trial", cls: "sbx" });
    assert.deepEqual(orgKind({ isSandbox: false, edition: "Enterprise Edition" }), { label: "Production", cls: "prod" });
    for (const o of [{ isSandbox: null }, {}, { isSandbox: undefined, edition: "Enterprise Edition" }, null, undefined]) {
      const k = orgKind(o);
      assert.equal(k.label, "Sandbox or production: not known");
      assert.equal(k.cls, "unknown");
      assert.notEqual(k.cls, "prod");
    }
  });

  await test("the demo wording is one text, and the demo line reads 'Demo: made-up data, no org connected'", async () => {
    assert.equal(DEMO_TEXT, "made-up data, no org connected");
    await withPage(async () => {
      const t = new El("div");
      showDemoOrg(t);
      assert.equal(t.textContent, "Demo: made-up data, no org connected");
      assert.equal(t.kids.length, 1, "badge and text are one flex item, no bare text node");
      assert.equal(t.kids[0].tagName, "span");
      assert.equal(t.kids[0].kids[0].className, "badge demo");
      assert.equal(t.kids[0].kids[0].textContent, "Demo");
      assert.equal(t.kids[0].kids[1].textContent, ": made-up data, no org connected");
    });
  });

  await test("org line: one fixed order (name, kind, dev badge, host); host and dev badge only when given", async () => {
    const d = describeOrgLine({ org: { name: "Acme Sandbox", isSandbox: true }, host: "acme.my.salesforce.com", dev: true });
    assert.deepEqual(d.items.map((i) => `${i.kind}:${i.text}`), ["name:Acme Sandbox", "badge:Sandbox", "badge:Local dev server", "host:acme.my.salesforce.com"]);
    assert.equal(d.name, "Acme Sandbox");
    const p = describeOrgLine({ org: { name: "Acme", isSandbox: false } });
    assert.deepEqual(p.items.map((i) => i.text), ["Acme", "Production"]);
    await withPage(async () => {
      const t = new El("div");
      const r = showOrg(t, { org: { name: "Acme", isSandbox: null }, host: "", dev: true });
      assert.equal(r.name, "Acme");
      const els = t.kids.filter((k) => k instanceof El);
      assert.deepEqual(els.map((e) => e.tagName), ["strong", "span", "span"]);
      assert.equal(els[1].className, "badge unknown");
      assert.equal(els[2].textContent, "Local dev server");
      assert.ok(!els.some((e) => e.className === "badge prod"));
    });
  });

  await test("org line text is set as text, never as HTML", async () => {
    await withPage(async () => {
      const t = new El("div");
      showOrg(t, { org: { name: "<img src=x onerror=alert(1)>", isSandbox: true }, host: "h" });
      assert.equal(t.kids[0].textContent, "<img src=x onerror=alert(1)>");
      assert.equal(t.kids[0].kids.length, 1);
    });
  });

  function mkCombo(extra = {}) {
    const input = new El("input"); const list = new El("ul"); list.id = "L"; list.hidden = true;
    const c = makeCombo({ input, list, search: (t) => ({ rows: [], empty: USER_NOT_FOUND }), render: renderUser, ...extra });
    return { c, input, list };
  }

  await test("combo: focus does not open the list by default; click, typing, ArrowDown and Alt+ArrowDown open it", async () => {
    await withPage(async () => {
      const { c, input, list } = mkCombo();
      input.focus();
      assert.equal(list.hidden, true);
      assert.equal(input.selected, 1, "select() on focus is kept");
      input.fire("click"); assert.equal(list.hidden, false);
      c.close(); assert.equal(list.hidden, true);
      input.value = "an"; input.fire("input"); assert.equal(list.hidden, false);
      c.close();
      input.fire("keydown", { key: "ArrowDown" }); assert.equal(list.hidden, false);
      c.close();
      input.fire("keydown", { key: "ArrowDown", altKey: true }); assert.equal(list.hidden, false);
    });
  });

  await test("combo: openOnFocus true opens on focus; focusQuietly never does", async () => {
    await withPage(async () => {
      const a = mkCombo({ openOnFocus: true });
      a.input.focus();
      assert.equal(a.list.hidden, false);
      const b = mkCombo({ openOnFocus: true });
      b.c.focusQuietly();
      assert.equal(b.list.hidden, true);
      assert.equal(b.input.focused, 1);
    });
  });

  await test("combo: nothing typed and no rows shows the hint; 'No user found' only after something is typed; emptyBlank wins over the hint", async () => {
    await withPage(async () => {
      const { c, input, list } = mkCombo();
      c.open();
      assert.equal(list.kids[0].textContent, "Start typing to search.");
      input.value = "zz"; input.fire("input");
      assert.equal(list.kids[0].textContent, USER_NOT_FOUND);
      const h = mkCombo({ emptyHint: "Type a name." });
      h.c.open();
      assert.equal(h.list.kids[0].textContent, "Type a name.");
      const b = mkCombo({ search: () => ({ rows: [], empty: "x", emptyBlank: "Nothing is controlled here." }) });
      b.c.open();
      assert.equal(b.list.kids[0].textContent, "Nothing is controlled here.");
    });
  });

  await test("combo: a late answer is still dropped, and Escape closes and restores", async () => {
    await withPage(async () => {
      let resolve1;
      const { c, input, list } = mkCombo({ search: (t) => (t === "a" ? new Promise((r) => { resolve1 = r; }) : { rows: [], empty: "none" }) });
      input.value = "a"; input.fire("input");
      input.value = "ab"; input.fire("input");
      resolve1({ rows: [{ label: "Late" }] });
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(list.kids[0].textContent, "none");
      input.fire("keydown", { key: "Escape" });
      assert.equal(list.hidden, true);
      assert.equal(input.value, "");
    });
  });

  await test("renderUser: name, username and profile, and an Inactive tag; USER_NOT_FOUND wording", () => {
    assert.deepEqual(renderUser({ name: "Ann Lee", username: "ann@x.test", profile: "Admin", isActive: true }), { main: "Ann Lee", tag: "", small: "ann@x.test · Admin" });
    assert.equal(renderUser({ name: "Bo", username: "bo@x.test", isActive: false }).tag, "Inactive");
    assert.equal(USER_NOT_FOUND, "No user found. Try a different part of the name or username.");
  });

  await test("setDisabledReason: disables with the reason after the button, keeps other describedby ids, and undoes only its own", async () => {
    await withPage(async () => {
      const box = new El("div");
      const b = new El("button"); b.id = "go"; b.setAttribute("aria-describedby", "other");
      box.append(b);
      const span = setDisabledReason(b, "Choose a user first.");
      assert.equal(b.disabled, true);
      assert.equal(span.className, "disabled-reason");
      assert.equal(span.textContent, "Choose a user first.");
      assert.equal(span.hidden, false);
      assert.equal(b.nextElementSibling, span);
      assert.equal(b.getAttribute("aria-describedby"), `other ${span.id}`);
      setDisabledReason(b, "Pick a permission.");
      assert.equal(box.kids.length, 2, "the span is made once");
      assert.equal(b.getAttribute("aria-describedby"), `other ${span.id}`);
      assert.equal(span.textContent, "Pick a permission.");
      setDisabledReason(b, "");
      assert.equal(b.disabled, false);
      assert.equal(span.textContent, "");
      assert.equal(span.hidden, true);
      assert.equal(b.getAttribute("aria-describedby"), "other");
      const c = new El("button"); box.append(c);
      const s2 = setDisabledReason(c, "No.");
      assert.ok(c.id && s2.id !== span.id);
      setDisabledReason(c, "");
      assert.equal(c.getAttribute("aria-describedby"), null);
    });
  });

  await test("form fields: --field-edge reaches 3:1 on --bg and --panel (light and dark); fields use it, buttons keep --line, no tool sets a field border back to --line", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const read = (f) => readFileSync(join(root, f), "utf8").replace(/\r\n/g, "\n");
    const css = read("shared/pack.css");
    const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const darkAt = css.indexOf("prefers-color-scheme: dark");
    assert.ok(darkAt > 0);
    for (const [mode, block] of [["light", css.slice(0, darkAt)], ["dark", css.slice(darkAt)]]) {
      const tok = (n) => (block.match(new RegExp(`--${n}:\\s*(#[0-9a-fA-F]{6})`)) || [])[1];
      const [edge, bg, panel] = [tok("field-edge"), tok("bg"), tok("panel")];
      assert.ok(edge && bg && panel, `${mode}: --field-edge, --bg and --panel are defined`);
      assert.ok(ratio(edge, bg) >= 3, `${mode}: edge on --bg ${ratio(edge, bg).toFixed(2)}`);
      assert.ok(ratio(edge, panel) >= 3, `${mode}: edge on --panel ${ratio(edge, panel).toFixed(2)}`);
    }
    assert.match(css, /\nselect, textarea, input:where\(:not\([^\n]*\{ border-color: var\(--field-edge\); \}/);
    assert.match(css, /:hover:not\(:disabled\)[^\n]*\{ border-color: var\(--text\); \}/);
    const base = css.match(/\nbutton, \.button, select, textarea, input:where[^{]*\{([^}]*)\}/);
    assert.ok(base && /border: 1px solid var\(--line\)/.test(base[1]), "buttons keep the --line border");
    assert.ok(!/--field-edge/.test(base[1]) && !/\n(button|\.button)[^{\n]*\{[^}]*--field-edge/.test(css), "no button rule uses --field-edge");
    const files = [];
    const scan = (d) => { for (const n of readdirSync(join(root, d))) { const r = `${d}/${n}`; if (statSync(join(root, r)).isDirectory()) scan(r); else if (/\.(css|html)$/.test(n)) files.push(r); } };
    for (const d of ["tools", "shared", "dev"]) scan(d);
    files.push("menu.html", "settings.html");
    // Every field id in the pages: input (not checkbox, radio, file, hidden, button, submit, reset, image, range, color), select, textarea.
    const notText = /^(checkbox|radio|file|hidden|button|submit|reset|image|range|color)$/i;
    const fieldIds = new Set();
    for (const f of files.filter((n) => n.endsWith(".html") && !n.startsWith("dev/") && !n.startsWith("shared/"))) {
      for (const t of read(f).matchAll(/<(input|select|textarea)\b[^>]*>/gi)) {
        const type = (t[0].match(/\btype\s*=\s*["']?([\w-]+)/i) || [])[1] || "";
        const id = (t[0].match(/\bid\s*=\s*["']([^"']+)["']/i) || [])[1];
        if (id && !(t[1].toLowerCase() === "input" && notText.test(type))) fieldIds.add(id);
      }
    }
    assert.ok(fieldIds.size >= 20, `field ids found in the pages: ${fieldIds.size}`);
    const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const idSel = new RegExp(`#(${[...fieldIds].map(escRe).join("|")})(?![\\w-])`);
    const tagSel = /(^|[\s,>+~])(input|select|textarea)\b/;
    for (const f of files) {
      for (const m of read(f).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/\bborder(-color)?\s*:[^;]*var\(--line\)/.test(m[2]) || /border-(top|bottom|left|right)/.test(m[2].replace(/border:/g, ""))) continue;
        if (idSel.test(m[1]) || (tagSel.test(m[1]) && !/button/.test(m[1]))) assert.fail(`${f}: a field rule uses var(--line): ${m[1].trim()}`);
      }
    }
    assert.ok(!/--eac-field-edge/.test(read("tools/eac/eac.css")), "the EAC page has no local field edge");
  });
  // ---------- afterPress: the box's blur work waits while a mouse button is held (#279) ----------
  const fakeWin = () => {
    const on = {};
    const w = {
      on,
      addEventListener(t, f, cap) { (on[t] ||= []).push({ f, cap }); },
      // Window capture listeners run first, then the target's own listener (the clicked button's handler).
      // The event's target is the window itself, as for a real window event.
      send(t, target) { for (const l of on[t] || []) if (l.cap) l.f({ type: t, target: w }); target?.(); },
      // An event on an element (for example a search box's blur) also passes through the window's capture listeners, with the element as target.
      sendFromElement(t, element, own) { for (const l of on[t] || []) if (l.cap) l.f({ type: t, target: element }); own?.(); },
    };
    return w;
  };
  const withWindow = async (fn) => {
    const had = globalThis.window;
    const w = fakeWin();
    globalThis.window = w;
    afterPress(() => {}); // installs the listeners on this window (on a page they are installed when combo.js loads)
    try { await fn(w); } finally { if (had === undefined) delete globalThis.window; else globalThis.window = had; }
  };
  const { afterPress } = await import("../shared/combo.js");

  await test("afterPress: no pointer down runs now (keyboard blur), and importing combo.js without a window is fine", async () => {
    await withWindow(() => { let n = 0; afterPress(() => n++); assert.equal(n, 1); });
  });

  await test("afterPress: pointer held, the work waits, then runs once at the click, before the clicked button's handler", async () => {
    await withWindow(async (w) => {
      const order = [];
      w.send("pointerdown");
      afterPress(() => order.push("leave"));
      assert.deepEqual(order, [], "not while the button is held");
      w.send("pointerup");
      w.send("click", () => order.push("button"));
      assert.deepEqual(order, ["leave", "button"]);
      await new Promise((r) => setTimeout(r, 5)); // the pointerup fallback must not run it a second time
      assert.deepEqual(order, ["leave", "button"]);
    });
  });

  await test("afterPress: release with no click runs it once just after pointerup; pointercancel does too", async () => {
    await withWindow(async (w) => {
      let n = 0;
      w.send("pointerdown"); afterPress(() => n++);
      w.send("pointerup");
      assert.equal(n, 0);
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(n, 1);
      w.send("pointerdown"); afterPress(() => n++);
      w.send("pointercancel");
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(n, 2);
      w.send("click"); await new Promise((r) => setTimeout(r, 5));
      assert.equal(n, 2, "never twice");
      afterPress(() => n++); assert.equal(n, 3, "after the press ends it runs at once again");
    });
  });

  await test("afterPress: the window losing focus while a button is held runs it once and ends the press", async () => {
    await withWindow(async (w) => {
      let n = 0;
      w.send("pointerdown"); afterPress(() => n++);
      assert.equal(n, 0, "deferred while held");
      w.send("blur");
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(n, 1);
      w.send("blur"); await new Promise((r) => setTimeout(r, 5));
      assert.equal(n, 1, "never twice");
      afterPress(() => n++); assert.equal(n, 2, "pointer no longer counted as down: runs at once");
    });
  });

  await test("afterPress: an element's blur (the search box, seen by the window's capture listener) does not end the press", async () => {
    await withWindow(async (w) => {
      let n = 0;
      const box = { tag: "input" };
      w.send("pointerdown");
      w.sendFromElement("blur", box, () => afterPress(() => n++)); // window sees the box's blur first, then the box's own handler runs
      assert.equal(n, 0, "still deferred: the page did not lose focus");
      w.send("click");
      assert.equal(n, 1, "runs at the click");
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(n, 1, "never twice");
    });
  });

  await test("combo: leaving the box with a mouse button held waits for the click, so the list does not close under the button", async () => {
    await withPage(async () => {
      await withWindow(async (w) => {
        const { c, input, list } = mkCombo({});
        c.set({ label: "Ann" }); input.value = ""; c.open();
        assert.equal(list.hidden, false);
        w.send("pointerdown");
        input.fire("blur");
        assert.equal(list.hidden, false, "list stays between mousedown and mouseup");
        assert.ok(c.chosen);
        w.send("click", () => { assert.equal(list.hidden, true); assert.equal(c.chosen, null, "emptied box is cleared before the button's handler"); });
      });
    });
  });

  await test("the four pages with their own picker code run their blur work through afterPress", async () => {
    const { readFileSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    for (const [f, re] of [
      ["tools/compare-groups/compare-groups.js", /input\.addEventListener\("blur", \(\) => afterPress\(/],
      ["tools/query/query.js", /qBox\.addEventListener\("blur", \(\) => afterPress\(/],
      ["tools/hierarchy/hierarchy.js", /input\.addEventListener\("blur", \(\) => afterPress\(/],
      ["tools/flow-usage/flow-usage.js", /input\.addEventListener\("blur", \(\) => afterPress\(/],
    ]) {
      const src = readFileSync(join(root, f), "utf8");
      assert.ok(re.test(src), `${f}: blur uses afterPress`);
      assert.ok(/import \{ afterPress \} from "..\/..\/shared\/combo\.js"/.test(src), `${f}: imports afterPress`);
    }
    assert.ok(/addEventListener\("blur", \(\) => afterPress\(leave\)\)/.test(readFileSync(join(root, "shared/combo.js"), "utf8")), "makeCombo blur uses afterPress");
  });
}

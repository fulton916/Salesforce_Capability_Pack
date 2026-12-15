// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The "choose the permission" part of the page, shared by "Where does a user get this permission?" and "Who has this permission?":
// the three kinds (a system permission, access to an object, access to a field), their search boxes, the level, and the note for an
// object that has no object permissions. The page gives it the ids of its own boxes (the same in both pages) and what to do when
// the choice changes. Org text is drawn only through `el` (textContent).

import { el, makeCombo } from "./combo.js";
import { readSystemList, readObjectList, readFieldDescribe } from "./permission-read.js";
import {
  matchItems, objectItems, fieldItems, noObjectPermissionsNote, OBJECT_LEVELS, FIELD_LEVELS, UNLISTED_FIELD_HINT, systemApiShort, fieldApiShort, errorWords,
} from "./permission-logic.js";

const LIST_CAP = 100;

/**
 * `opts`:
 *  - `$`                 the page's query function (`(sel) => element`)
 *  - `demo`, `model()`   demo mode and the made-up org (`model.systemPermissions`, `.objects`, `.fields`)
 *  - `api()`             the connected SfApi (or null)
 *  - `onChange()`        the choice changed (kind, permission, object or field): the page drops its answer and updates its button
 *  - `onDirty()`         a box says something other than the chosen row (typed over it): the page hides the answer
 *  - `onEnter()`         Enter in a box with no list open
 *  - `onLevel()`         the level changed (same facts, no new read)
 *  - `onError(message, raw)`  a list could not be read
 *  - `afterUseSystem()`  a button of the object note chose a system permission (the page moves focus)
 */
export function createPermissionPicker(opts) {
  const { $, demo } = opts;
  const state = { kind: "system", system: null, object: null, field: null, level: "read" };
  const combos = {};

  const listCache = new Map();
  function cachedList(key, load) {
    if (!listCache.has(key)) {
      const p = load();
      p.catch(() => listCache.delete(key)); // a failure is not kept
      listCache.set(key, p);
    }
    return listCache.get(key);
  }
  const lists = {
    system: () => cachedList("system", async () => (demo ? opts.model().systemPermissions : await readSystemList(opts.api()))),
    objects: () => cachedList("objects", async () => (demo ? opts.model().objects : await readObjectList(opts.api()))),
    fieldObjects: () => cachedList("fieldObjects", async () => (demo ? opts.model().objects : objectItems(await readFieldDescribe(opts.api())))),
    fields: (objectApi) => cachedList(`fields:${objectApi}`, async () => (demo ? opts.model().fields[objectApi] || [] : fieldItems(await readFieldDescribe(opts.api()), objectApi))),
  };

  const asRows = (items, text) => { const r = matchItems(items, text, LIST_CAP); return { rows: r.items, total: r.total }; };
  const itemRender = (i) => ({ main: i.label, small: i.api, mono: true });
  // In the object list, an object without object permissions says so (a quiet tag, not the red one for inactive users).
  const objectRender = (i) => ({ ...itemRender(i), tag: state.kind === "object" && i.noObjectPermissions ? "No object permissions" : "", tagClass: "tag-note" });
  const systemRender = (i) => ({ main: i.label, small: systemApiShort(i.api), mono: true }); // "ExportReport", not "PermissionsExportReport"
  const fail = (fallback) => (e) => { const w = errorWords(e, fallback); opts.onError?.(w.message, w.raw); };

  /** The chosen object when it takes no object permissions (and the kind is "object"), else null. */
  const noObjectPerms = () => (state.kind === "object" && state.object?.noObjectPermissions ? state.object : null);

  combos.system = makeCombo({
    input: $("#systemInput"), list: $("#systemList"),
    search: async (typed) => asRows(await lists.system(), typed),
    render: systemRender,
    onPick: (i) => { state.system = i; opts.onChange(); },
    onClear: () => { state.system = null; opts.onChange(); },
    onDirty: () => opts.onDirty(),
    onEnter: () => opts.onEnter(),
    onError: fail("The list of system permissions could not be read."),
  });

  combos.object = makeCombo({
    input: $("#objectInput"), list: $("#objectList"),
    search: async (typed) => asRows(await (state.kind === "field" ? lists.fieldObjects() : lists.objects()), typed),
    render: objectRender,
    onClear: () => {
      state.object = null;
      state.field = null;
      showObjectNote();
      combos.field.set(null);
      combos.field.disable(true, "Pick the object first, then search for the field");
      opts.onChange();
    },
    onDirty: () => opts.onDirty(),
    onPick: (i) => {
      state.object = i;
      state.field = null;
      combos.field.set(null);
      combos.field.disable(state.kind !== "field", "Search for a field of this object");
      opts.onChange();
      showObjectNote();
      if (state.kind === "field") { combos.field.focusQuietly(); combos.field.open(); } // the person just chose the object: show its fields
    },
    onEnter: () => opts.onEnter(),
    onError: fail("The list of objects could not be read."),
  });

  combos.field = makeCombo({
    input: $("#fieldInput"), list: $("#fieldList"),
    search: async (typed) => {
      const items = await lists.fields(state.object.api);
      const r = asRows(items, typed);
      // Fields that are not listed are not controlled by field permissions.
      r.empty = UNLISTED_FIELD_HINT;
      r.emptyBlank = "No field of this object is controlled by field permissions. Everyone with access to the object sees all of its fields.";
      return r;
    },
    render: (f) => ({ main: f.label, small: fieldApiShort(f.api, state.object?.api), mono: true }),
    onPick: (f) => { state.field = f; opts.onChange(); },
    onClear: () => { state.field = null; opts.onChange(); },
    onDirty: () => opts.onDirty(),
    onEnter: () => opts.onEnter(),
    onError: fail("The list of fields could not be read."),
  });
  combos.field.disable(true);

  function showKind() {
    const k = state.kind;
    $("#systemBox").hidden = k !== "system";
    $("#objectBox").hidden = k === "system";
    $("#fieldBox").hidden = k !== "field";
    $("#levelBox").hidden = k === "system" || !!noObjectPerms();
    const levels = k === "field" ? FIELD_LEVELS : OBJECT_LEVELS;
    $("#level").replaceChildren(...levels.map((l) => el("option", { value: l.key, text: l.label })));
    $("#level").value = state.level = "read";
  }

  function setKind(kind) {
    state.kind = kind;
    state.system = state.object = state.field = null;
    for (const k of ["system", "object", "field"]) combos[k].set(null);
    combos.field.disable(true, "Pick the object first, then search for the field");
    opts.onChange();
    showKind();
    showObjectNote();
  }

  for (const r of document.querySelectorAll('input[name="kind"]')) {
    r.addEventListener("change", () => { if (r.checked) setKind(r.value); });
  }

  // The note under the Object box for an object that has no object permissions. It is drawn once the system permission list is known
  // (noteRun drops a late list), and only shown while the box still says the chosen object (`view`).
  let noteRun = 0;
  const note = { ready: false };
  async function showObjectNote() {
    const box = $("#objectNote");
    const token = ++noteRun;
    note.ready = false;
    box.replaceChildren();
    $("#levelBox").hidden = state.kind === "system" || !!noObjectPerms();
    const obj = noObjectPerms();
    if (obj) {
      let list = null;
      try { list = await lists.system(); } catch { /* the note then names the permissions in words */ }
      if (token !== noteRun) return;
      const n = noObjectPermissionsNote(obj, list);
      box.append(el("p", { text: n.lead }));
      if (n.permissions.length) box.append(el("div", { class: "note-actions" }, n.permissions.map((p) => el("button", { type: "button", text: p.label, onclick: () => useSystem(p) }))));
      if (n.after) box.append(el("p", { text: n.after }));
      note.ready = true;
    }
    opts.onDirty();
  }

  /** Switch to "A system permission" with this one chosen. The page decides where the focus goes. Nothing is read. */
  function useSystem(p) {
    $('input[name="kind"][value="system"]').checked = true;
    setKind("system");
    state.system = p;
    combos.system.set(p);
    opts.onChange();
    opts.afterUseSystem?.();
  }

  $("#level").addEventListener("change", () => {
    state.level = $("#level").value;
    opts.onLevel?.();
  });

  /** The permission as the readers want it, or null while it is not fully chosen (or the object has no object permissions). */
  function specNow() {
    if (state.kind === "system") return state.system ? { kind: "system", api: state.system.api, label: state.system.label } : null;
    if (!state.object || noObjectPerms()) return null;
    const base = { kind: state.kind, object: state.object.api, objectLabel: state.object.label };
    if (state.kind === "object") return base;
    return state.field ? { ...base, field: state.field.api, fieldLabel: state.field.label } : null;
  }

  return {
    state, combos, lists, specNow, useSystem, showKind, showObjectNote,
    /** True while any search box says something other than what was chosen. */
    isDirty: () => Object.values(combos).some((c) => c.isDirty()),
    /** The object note may show only while the Object box still says the chosen object. */
    noteVisible: () => note.ready && !combos.object.isDirty(),
  };
}

<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# CLAUDE.md — chrome-extension

Before changing a tool, read `docs/tools/<tool>.md` (named like its folder under `tools/`; also `files.md`, `general.md`, `org-write.md`). Which tool answers which question is in `docs/tools/when-to-use.md`; read it only when someone asks which tool to use.

(Formerly `sf-psg-compare`. Saved-file schema ids such as `sf-psg-snapshot/3` keep the old name on purpose.)

## What this is

A Chrome MV3 extension (plain ES modules, no build step, no dependencies) with a toolbar menu of tools. The one list of the tools (id, title, description, menu section, developer flag) is `shared/tool-list.js`; this file does not repeat the names. The tools are read-only unless the person turns on "Allow changes to Salesforce" in Settings (five tools use it: "All fields of this record", "Edit a related list", "Import or update records", "Why can't this user log in?" and the Add list of "Einstein Activity Capture (email and calendar)"). It reads the
org through the REST API with the user's existing browser session and never writes to the org unless that switch is on (see "Allow changes to Salesforce"). One exception to "GET only", approved by the user: a fixed read-only Metadata API `readMetadata` request for allow-listed types (today `SharingRules`, `AssignmentRules` and `EscalationRules`), see `shared/metadata-read.js` and `docs/tools/record-access.md`.
Visible text says "license"; data keys keep the old `licence` spelling so saved files still load.
Visible text avoids "PSG" and "snapshot" (say "saved group file"); code and developer docs may use them.

## Folder layout and naming

People "Load unpacked" this folder: `manifest.json` sits directly inside it.

```
manifest.json, menu.html, menu.js    the toolbar menu
settings.html, settings.js           the Settings page (manifest `options_ui`): turn tools on or off in the menu, and set their order
shared/        the code several tools share (see `docs/tools/files.md`, "The shared/ entry of the layout block")
tools/<tool>/  one folder per tool, named by the tool's `id` in `shared/tool-list.js`
icons/, samples/, tests/, dev/dev_server.py
docs/tools/    one file per tool (`<tool>.md`, named like its folder under `tools/`), plus `files.md`, `general.md`, `org-write.md` and `when-to-use.md`
```

Naming rule: the folder is the tool's short name. `<tool>.html`, `<tool>.js` and `<tool>.css` are the page,
`<tool>-read.js` reads Salesforce, `<tool>-logic.js` is pure logic (no browser, no network), and any further part is
`<tool>-<part>.js` (flow-usage has `-scan`, `-object` and `-places`). Compare-groups has `compare-groups.css` (its extra-panel, filter and row-tint styles), loaded after `shared/pack.css`, the
common stylesheet every page loads first.

A tool does not import from or link to another tool's folder, and `menu.js` and `settings.js` import nothing from `tools/`. Code
several tools need lives in `shared/` (a layout test checks this). Shared reads are named `<what>-read.js`, pure helpers
`<what>-logic.js` or by what they do (`recordid.js`, `pageurl.js`), and styles used by more than one page `<what>.css`.

Chrome refuses to load an unpacked extension that contains any file or folder whose name starts with `_`
(for example `__pycache__`). A test fails if one exists; delete it before loading.

## Allow changes to Salesforce (`shared/org-write.js`, `shared/change-panel.js`, the Settings switch)

The switch `allowChanges` (Settings, off, read by `readAllowChanges`, watched by `watchAllowChanges`, both in `shared/menu-settings.js`) is the one gate for every change. It counts for every org in the browser, production too, and survives an update. `shared/org-write.js` is the only code that sends a change: PATCH (update) and POST (create) to `/services/data/vNN.N/composite/sobjects`, `allOrNone` false, at most 200 records a request, 2,000 a run, header `Sforce-Auto-Assign: FALSE` (without it Salesforce runs assignment rules and moves owners), every request with `redirect: "error"`. The switch is read again before every request. Read the header of that file; it lists every step. Used by the tool folders `record-fields`, `related-edit`, `import-records`, `login-check` and `eac` (the last two through named actions, see `docs/tools/org-write.md`).

**A later tool must:**
1. Pass plain data in (strings, numbers, true/false, empty, a list of strings for a multi-select). The input is copied once and anything else is refused.
2. Ask `canChangeObject(object, describe)` before it shows a change button (the allow list is `CHANGEABLE_STANDARD` plus plain `__c`).
3. Hide its change buttons with `hideUnlessAllowed(...elements)` from `shared/change-panel.js`.
4. Make a plan with `planUpdate(api, {object, changes})` or `planCreate(api, {object, records})`. Only a plan from there can be saved.
5. Show it with `mountChangePanel(container, plan, {onDone})`. The panel calls `savePlan` after the typed confirmation.
6. Import `shared/change-panel.css`, and add its folder name to `TOOLS_USING_CHANGES` in `tests/org_write_tests.mjs` (the scan fails for any tool folder that imports these files and is not listed).

**Never add:** a delete, an upsert, a deploy, an Apex or Tooling call, a way to pass in an address, method or header, a duplicate-rule bypass, a retry after a send, a second place that calls `fetch` with a method, anything that stores the switch outside `menu-settings.js`, a change to users (other than the two named actions that unfreeze or unlock), permissions, sharing or settings, or a redirect that is followed. Do not weaken a check to make a tool work; change the tool.

**Named actions** (`NAMED_ACTIONS`), what the panel can show, picklist values, the dev server and how to test: `docs/tools/org-write.md`.

## Working on the code

1. Keep `tools/compare-groups/compare-groups-logic.js` (and every `<tool>-logic.js`) free of browser and network APIs; it is what the tests exercise.
2. Keep every org call a read (`query`, `count`, `describe`). The two exceptions are `shared/org-write.js` and
   `readMetadata` in `shared/metadata-read.js`; "Allow changes to Salesforce" and "Guardrails" say what they may do. Never add a third.
3. Match items across orgs by API name (namespace included), never by Id.
4. Never insert org data with `innerHTML`; use the `el()` helper.
5. If you change the snapshot shape, bump `SNAPSHOT_SCHEMA`, keep `validateSnapshot` in step (both in
   `tools/compare-groups/compare-groups-read.js`), and
   regenerate the samples: `python tests/make_samples.py`.
6. Locally, run only the tool's test files: `node tests/run_tests.mjs <word>` runs the files in
   `TEST_FILES` whose name contains the word (for example `eac`). CI runs the full suite
   (`node tests/run_tests.mjs`, which must end "All N checks passed.") on every pull request; do not
   run it locally.
7. To see the page: `python dev/dev_server.py --no-org`, open
   `http://127.0.0.1:8780/tools/compare-groups/compare-groups.html?demo=1`. Against a live org (the server forwards reads only;
   use an org the user named, or a scratch org or dev org this chat claimed): `python dev/dev_server.py --target-org <alias>`, open `?dev=1`. Pages
   reload by themselves on file changes, so there is no need to ask the user to reload Chrome.
8. Write UI text for admins, not developers: labels before API names, plain words, no raw
   error dumps in the main view (they go under "Notes" or a folded "Technical details").

## Adding a tool

Every place a new tool is registered (a test, `tool list: every tool is named ...` in `tests/settings_tests.mjs`, fails if the names are missing from the five text places; nothing in the docs or tests counts the tools, so no number needs editing):

1. `shared/tool-list.js`: the entry (`id` = the folder name under `tools/`, `page`, `title`, `description`, menu flags). A main tool also gets a `section` (one of the ids in `SECTIONS` in the same file: "access", "problems", "setup"), a `description` of 12 words or fewer in plain words, and optional `keywords` (plain words people may type in the menu's filter box). Put it where it belongs in the default order. For a developer tool add `group: "developer"`: it stays out of the menu and Settings until the person turns on "Show developer tools in the menu".
2. `tools/<id>/`: `<id>.html`, `<id>.js`, `<id>-read.js` (the layout test asks for these three), and `<id>-logic.js`, CSS and `samples/` as needed. Header: licence comment first; `id="feedback"` links.
3. `shared/feedback.js`: a `FEEDBACK_TOOLS` entry whose label is `<title> (extension)`.
4. `.github/ISSUE_TEMPLATE/bug.yml` and `enhancement.yml`: the same label as a dropdown option.
5. `README.md` (repo root: the tool list) and `chrome-extension/README.md` (the intro, the menu buttons, the default order in "Choose which tools show in the menu", and a section for the tool). That README is over 300 KB: find each place with Grep, never read the whole file. The root `CLAUDE.md` needs an edit only when the tool can change data (its chrome-extension line and its guardrail name those tools).
6. `docs/tools/<id>.md`: a section for the tool. `package.json` description (and `manifest.json` description only if it names tools). `docs/tools/when-to-use.md`: a line for the question the tool answers.
7. Tests: `tests/<id>_tests.mjs`, added to `tests/run_tests.mjs`. Derive any list of tools from `TOOLS`; do not write a count. The layout test in `tests/run_tests.mjs` ("every tool folder has its page") already takes its list from `TOOLS`, so it needs no edit.

## Guardrails

- Writes: read-only unless the person turns on "Allow changes to Salesforce". The only code that sends a change is `shared/org-write.js`; see that section. Never add another way to send (a test scans every source file).
- No telemetry, no remote code (MV3 forbids it), no requests to any host but the org. The one other thing allowed is opening a github.com new-issue tab (`feedback.js`) that the user submits themselves; no org data in it (no host, org name, user names or page URL), no GitHub API calls, no tokens.
- `chrome.storage` is used only by `shared/menu-settings.js`, only for four values: the list of hidden tool ids (`hiddenTools`), the order of the tool ids (`toolOrder`), the developer switch (`showDeveloperTools`, a boolean) and the changes switch (`allowChanges`, a boolean, off unless exactly `true`), local area only; the sync area is never used. Never store the session id, host, org data or user names; no `localStorage` anywhere. A test checks that the store is the only file that uses browser storage; the other guards still ban it in every other file.
- Do not commit snapshots taken from a real org. `.gitignore` ignores `snapshots/` and
  `psg_*.json` outside `samples/`.
- Ideas may come from other browser extensions. Never copy code from them.

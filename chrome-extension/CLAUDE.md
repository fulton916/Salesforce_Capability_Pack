<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# CLAUDE.md — chrome-extension

Before changing a tool, read `docs/tools/<tool>.md` (named like its folder under `tools/`; also `files.md`, `general.md`, `org-write.md`).

(Formerly `sf-psg-compare`. Saved-file schema ids such as `sf-psg-snapshot/3` keep the old name on purpose.)

## What this is

A Chrome MV3 extension (plain ES modules, no build step, no dependencies) with tools that are read-only unless the person turns on "Allow changes to Salesforce" in Settings (five tools use it: "All fields of this record", "Edit a related list", "Import or update records", "Why can't this user log in?" and the Add list of "Einstein Activity Capture (email and calendar)"),
named in the toolbar menu "Compare profiles, permission sets or groups", "User access summary and comparison", "What broke since yesterday?", "Einstein Activity Capture (email and calendar)", "Territory & role hierarchy", "Why is this account in this territory, or not?", "Why can a user see this record?", "Record Finder", "All fields of this record", "Edit a related list", "What happens if I change this account's owner?", "What happens if I merge these accounts?", "Where is it used?", "Field list for Excel", "Opportunity stage map", "Forecast setup check", "Where does a user get this permission?", "Why can't this user see this field?", "Who has this permission?", "What breaks if this person leaves?", "Will this email be delivered?", "Search the Setup Audit Trail", "Why does this case have this owner?", "Did everything reach production?", "Page details for a ticket", "Why did this fail?" and, as developer tools, "Run a query (SOQL)", "Import or update records", "What changed recently, with package.xml", "Check a flow for common problems" and "Compare one flow, class or rule between two orgs". It reads the
org through the REST API with the user's existing browser session and never writes to the org unless that switch is on (see "Allow changes to Salesforce"). One exception to "GET only", approved by the user: a fixed read-only Metadata API `readMetadata` request for allow-listed types (today `SharingRules`, `AssignmentRules` and `EscalationRules`), see `shared/metadata-read.js` and the record access section.
Visible text says "license"; data keys keep the old `licence` spelling so saved files still load.
Visible text avoids "PSG" and "snapshot" (say "saved group file"); code and developer docs may use them.

## Folder layout and naming

People "Load unpacked" this folder: `manifest.json` sits directly inside it.

```
manifest.json, menu.html, menu.js    the toolbar menu
settings.html, settings.js           the Settings page (manifest `options_ui`): turn tools on or off in the menu, and set their order
shared/        the code several tools share (see `docs/tools/files.md`, "The shared/ entry of the layout block")
tools/<tool>/  one folder per tool: compare-groups, user-access, eac, hierarchy, territory-check, go-live-check, record-access, record-finder, record-fields, related-edit, owner-change, merge-check, flow-usage, field-list, stage-map, forecast-check, who-grants, field-visibility, who-has, login-check, leaver-check, email-check, audit-trail, case-routing, page-details, error-tracer, query, import-records, recent-changes, flow-check, compare-component, what-broke
icons/, samples/, tests/, dev/dev_server.py
docs/tools/    one file per tool (`<tool>.md`, named like its folder under `tools/`), plus `files.md`, `general.md` and `org-write.md`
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

## When to use it

- "What's the difference between these two PSGs?", "does group X give anything group Y doesn't?",
  "is the sandbox PSG the same as production?" → Compare profiles, permission sets or groups.
- "What can this user access?", "how do these two users differ?" → User access summary and comparison.
- "Who is in each Einstein Activity Capture configuration, who is not connected, can I get one configuration's people into Excel, or prepare an add, move or remove?" → Einstein Activity Capture (email and calendar).
- Field-level scoping for translations → `sf-translation-toolkit`, not this.
- Removing assignments → `sf-user-access-teardown`, not this.
- "Show me the whole role or territory tree", "get one branch into Excel" → the hierarchy page.
- "Why is this account in this territory?", "why is it missing from that one?", "which rule line failed?" → Why is this account in this territory, or not?
- "Why can (or can't) this user see this record?", "why does A see it and B not?" → the record access page.
- "I only know part of a name, number or phone: find the record and open it" → Record Finder.
- "Change the Title and Phone of many contacts on one account at once" → Edit a related list.
- "What happens to the contacts, opportunities, teams and shares if I change this account's owner?" → What happens if I change this account's owner?
- "I am about to merge duplicate accounts: what will I lose, and will Salesforce allow it?" → What happens if I merge these accounts?
- "Which flows use this field?", "what does each flow do with it?", "which flows mention this record Id?",
  "which flows run when an Account is saved, and in what order?", "which flows change or read Accounts?" → Where is it used?
- "I need to raise a ticket and give support my org, user and page" → Page details for a ticket.
- "A user hit an error: what failed, where, and for which user?" (from a debug log) → "Why did this fail?"
- "Does this user get Delete on Account / View Setup / Edit on this field, and from where? Did muting remove it?" → Where does a user get this permission?
- "Why can't this user see this field on the record page: field access, record type, layout or Lightning page?" → Why can't this user see this field?
- "Who can delete accounts, who has Modify All Data, and how did each of them get it?" (the whole list, for an auditor) → Who has this permission?
- "We are deactivating this person: what will stop working and what needs a new owner?" → What breaks if this person leaves?
- "Which sender addresses will Salesforce refuse because their domain is not verified, and which flows or email alerts use them?" → Will this email be delivered?
- "Who changed this permission set, field or user in Setup, and when?" (without downloading the audit trail file) → Search the Setup Audit Trail.
- "We went live: what did not arrive in production, or arrived switched off?" (flows, validation rules, scheduled jobs, custom fields) → Did everything reach production?
- "Why did this case go to that queue or person?" (owner history, assignment rule, flows, Omni-Channel) → Why does this case have this owner?
- "Show me every case assignment rule entry, flow and Omni-Channel routing configuration in one list / in Excel" → the "See all case routing rules" page (a link on Why does this case have this owner?).
- "What changed in the last week, and can I get it as a package.xml?" → What changed recently, with package.xml.
- "Document these objects: every field with its type, description, help text, required setting, picklist values and last change, in one Excel file; which custom fields have no description?" → Field list for Excel.
- "What opportunity stages do we have, which record types and sales processes use them, and which look wrong?" → Opportunity stage map.
- "Why is our forecast wrong: which roles or territories have no forecast manager, who forecasts after leaving, and who has no quota?" → Forecast setup check.
- "Which flows have risky steps: records changed inside a loop, steps with no error path, record Ids typed in, old API versions, no description?" → Check a flow for common problems.
- "Is this class, trigger, flow or validation rule the same in production as in the sandbox, and what exactly differs?" → Compare one flow, class or rule between two orgs.

## Working on the code

1. Keep `compare-groups-logic.js` free of browser and network APIs; it is what the tests exercise.
2. Keep every org call a read (`query`, `count`, `describe`). Do not add DML, Metadata API
   deploys, or anything that changes the org. The only way to change the org is `shared/org-write.js` (see "Allow changes to Salesforce"). The other exception is `readMetadata` in `shared/metadata-read.js` (a fixed, allow-listed, read-only Metadata API request; the only place a request method is set).
3. Match items across orgs by API name (namespace included), never by Id.
4. Never insert org data with `innerHTML`; use the `el()` helper.
5. If you change the snapshot shape, bump `SNAPSHOT_SCHEMA`, keep `validateSnapshot` in step, and
   regenerate the samples: `python tests/make_samples.py`.
6. Locally, run only the tool's test files: `node tests/run_tests.mjs <word>` runs the files in
   `TEST_FILES` whose name contains the word (for example `eac`). CI runs the full suite
   (`node tests/run_tests.mjs`, which must end "All N checks passed.") on every pull request; do not
   run it locally.
7. To see the page: `python dev/dev_server.py --no-org`, open
   `http://127.0.0.1:8780/tools/compare-groups/compare-groups.html?demo=1`. Against a live org (read-only, only the org
   the user names): `python dev/dev_server.py --target-org <alias>`, open `?dev=1`. Pages
   reload by themselves on file changes, so there is no need to ask the user to reload Chrome.
8. Write UI text for admins, not developers: labels before API names, plain words, no raw
   error dumps in the main view (they go under "Notes" or a folded "Technical details").

## Adding a tool

Every place a new tool is registered (a test, `settings: every tool is named ...`, fails if the names are missing from the six text places; nothing in the docs or tests counts the tools, so no number needs editing):

1. `shared/tool-list.js`: the entry (`id` = the folder name under `tools/`, `page`, `title`, `description`, menu flags). A main tool also gets a `section` (one of the ids in `SECTIONS` in the same file: "access", "problems", "setup"), a `description` of 12 words or fewer in plain words, and optional `keywords` (plain words people may type in the menu's filter box). Put it where it belongs in the default order. For a developer tool add `group: "developer"`: it stays out of the menu and Settings until the person turns on "Show developer tools in the menu".
2. `tools/<id>/`: `<id>.html`, `<id>.js`, `<id>-read.js` (the layout test asks for these three), and `<id>-logic.js`, CSS and `samples/` as needed. Header: licence comment first; `id="feedback"` links.
3. `shared/feedback.js`: a `FEEDBACK_TOOLS` entry whose label is `<title> (extension)`.
4. `.github/ISSUE_TEMPLATE/bug.yml` and `enhancement.yml`: the same label as a dropdown option.
5. `README.md` (repo root: the tool list), `chrome-extension/README.md` (the intro, the menu buttons, the default order in "Choose which tools show in the menu", and a section for the tool) and the root `CLAUDE.md` (the chrome-extension line).
6. `docs/tools/<id>.md`: a section for the tool. `package.json` description (and `manifest.json` description only if it names tools).
7. Tests: `tests/<id>_tests.mjs`, added to `tests/run_tests.mjs`. Derive any list of tools from `TOOLS`; do not write a count. The layout test in `tests/run_tests.mjs` ("every tool folder has its page") already takes its list from `TOOLS`, so it needs no edit.

## Guardrails

- Writes: read-only unless the person turns on "Allow changes to Salesforce". The only code that sends a change is `shared/org-write.js`; see that section. Never add another way to send (a test scans every source file).
- No telemetry, no remote code (MV3 forbids it), no requests to any host but the org. The one other thing allowed is opening a github.com new-issue tab (`feedback.js`) that the user submits themselves; no org data in it (no host, org name, user names or page URL), no GitHub API calls, no tokens.
- `chrome.storage` is used only by `shared/menu-settings.js`, only for four values: the list of hidden tool ids (`hiddenTools`), the order of the tool ids (`toolOrder`), the developer switch (`showDeveloperTools`, a boolean) and the changes switch (`allowChanges`, a boolean, off unless exactly `true`), local area only; the sync area is never used. Never store the session id, host, org data or user names; no `localStorage` anywhere. A test checks that the store is the only file that uses browser storage; the other guards still ban it in every other file.
- Do not commit snapshots taken from a real org. `.gitignore` ignores `snapshots/` and
  `psg_*.json` outside `samples/`.
- Verified against a live sandbox (read-only, through the dev server): fields, objects, system
  permissions, tabs, setup-item names, component lists, user counts, and what muting takes away
  for fields, objects, system permissions and tabs. Muted apps, Apex classes, Visualforce pages and custom permissions were also checked live (developer org, 2026-12-14): listed correctly under Removed by muting; tabs, counts, CSV and report agree. Fixed in code (issue #226): the "No permissions were found" warning now counts every kind a group gives (`givesNothing`), muted setup items carry their own type label, and a muted item shows "Removed by muting" on the Apps and Custom permissions tabs. Issue #226 is fixed and was checked live in the developer org on 2026-12-14: no false warning for a muting group or the two compared, the warning still shows for a group that gives nothing, and the type labels and hints agree on the page, CSV and report. Not checked live: that an item never given shows no hint (covered offline). Not verified: the
  extension's own cookie session path, opening the CSV in Excel. Say so when reporting results.

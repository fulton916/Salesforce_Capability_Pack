<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Pending cleanup (deferred edits)

The shared list of edits that were put off on purpose, so they do not get forgotten. Every
session reads this file before planning work (see [CLAUDE.md](CLAUDE.md)).

Add an entry when a brief or task scope says to leave a file alone (for example because another
session is working there) but your work needs a change in that file.

## Entry format

```
### <short title>
- Date: YYYY-MM-DD
- File(s): path(s)
- Change: the exact change or text to apply
- Deferred because: what is blocking it (for example "another session is changing X on branch Y")
- Belongs to: branch or PR
- Added by: session or role
```

## How to clear an entry

Once the blocker is gone (that branch or PR is merged or abandoned), make the change in its own
small PR, on the tiny or full path (see `.claude/agents/project-manager.md`). Delete the entry in
the same change.

## Open items

### Pages switch to the shared org line (#246)
- Date: 2026-12-15
- File(s): the `showOrg`/`orgKind` copies and demo lines in tools/audit-trail, case-routing (both pages), compare-component, compare-groups, eac, email-check, error-tracer, field-list, field-visibility, flow-check, flow-usage, go-live-check, hierarchy, import-records, leaver-check, login-check, page-details, query, recent-changes, record-access, record-fields, user-access, what-broke, who-grants, who-has (the `.js` file of each); then `shared/pack.css`
- Change: replace each page's own `showOrg`/`orgKind` and its demo line with `showOrg(target, {org, host, dev})`, `showDemoOrg(target)` and `orgKind` from `shared/org-line.js` (one demo wording, "Demo: made-up data, no org connected"; "not known" uses `.badge.unknown`). what-broke gains the host and dev-server badge; import-records puts the name first. When no page writes "DEMO" any more, remove the `.badge.demo` lowercase trick (`text-transform` and `::first-letter`) from `shared/pack.css`.
- Deferred because: tool files are out of #246's scope; each page issue (#247 to #253) does its own pages.
- Belongs to: #247 to #253
- Added by: #246 project manager

### Sticky header on pages that change records (#246)
- Date: 2026-12-15
- File(s): tools/record-fields/record-fields.html, tools/login-check/login-check.html, tools/eac/eac.html, tools/import-records/import-records.css
- Change: `<header class="top">` becomes `<header class="top sticky">` on the three pages (the style is now in `shared/pack.css`); delete the duplicate `header.top.sticky` rule from import-records.css.
- Deferred because: tool files are out of #246's scope.
- Belongs to: #249 (login-check, eac), #250 (record-fields), #253 (import-records)
- Added by: #246 project manager

### Pages use the shared search box, folds and disabled reason (#246)
- Date: 2026-12-15
- File(s): tools/leaver-check, login-check, record-access, user-access, audit-trail, recent-changes (own user lists); tools/who-grants/who-grants.js line 87 and tests/who_grants_tests.mjs line 1703; every page with a long intro or a demo panel; pages with a disabled run button (compare-groups, page-details, flow-check and the access tools)
- Change: switch own user lists to `makeCombo` with `render: renderUser` and `empty: USER_NOT_FOUND` (shared/combo.js); leaver-check stops its list opening on load. who-grants can use `focusQuietly()` and drop the `close()` after focus (update the test regex). Intros: one sentence, the rest in `<details class="how"><summary>How this works</summary>...`; demo help in `<details class="demo-try"><summary>Things to try in this demo (n)</summary>...`, closed, under the intro. Disabled run buttons say why with `setDisabledReason` (shared/button-reason.js). Pressed `.seg` switches get a visible label with `.seg-field`/`.seg-label`. Local `.setup-link` overrides (login-check.css) and the recent-changes disabled-button style should be checked against the shared ones.
- Deferred because: tool files are out of #246's scope.
- Belongs to: #247 to #253
- Added by: #246 project manager

### Document the new shared helpers (#246)
- Date: 2026-12-15
- File(s): chrome-extension/docs/tools/files.md
- Change: add `shared/org-line.js` (`orgKind`, `describeOrgLine`, `showOrg`, `showDemoOrg`, `DEMO_TEXT`), `shared/button-reason.js` (`setDisabledReason`), and the new `combo.js` parts (`openOnFocus` default false, `focusQuietly`, `emptyHint`, `emptyBlank`, `renderUser`, `USER_NOT_FOUND`) to the shared/ list.
- Deferred because: docs are out of #246's scope.
- Belongs to: the first page issue that adopts them, or a tiny docs PR after #246 merges
- Added by: #246 project manager

### field-visibility: show the field list after the object is chosen (#246)
- Date: 2026-12-15
- File(s): chrome-extension/tools/field-visibility/field-visibility.js (line 121), and its test if it matches that line
- Change: `combos.field.input.focus();` becomes `combos.field.focusQuietly(); combos.field.open();`. Since #246 the shared search box no longer opens its list on focus, so after choosing an object the Field box has the focus but its list opens only on a click, typing or ArrowDown (before, it opened by itself; who-has and who-grants already do this through shared/permission-picker.js).
- Deferred because: tool files are out of #246's scope.
- Belongs to: #248
- Added by: #246 project manager

### recent-changes: disabled buttons without opacity (#246)
- Date: 2026-12-15
- File(s): chrome-extension/tools/recent-changes/recent-changes.css (line 63), chrome-extension/tests/recent_changes_tests.mjs
- Change: drop `opacity: .75` from the disabled `.actionrow` buttons and use the shared `--disabled-text` / `--disabled-bg` tokens (shared/pack.css); update the test that expects that rule.
- Deferred because: tool files are out of #246's scope.
- Belongs to: #251
- Added by: #246 project manager

### Docs for the new toolbar menu (#247)
- Date: 2026-12-15
- File(s): chrome-extension/README.md ("Choose which tools show in the menu"), chrome-extension/docs/tools/files.md (the `shared/tool-list.js`, `shared/menu-settings.js` and `menu.js` lines), chrome-extension/CLAUDE.md ("Adding a tool", item 1)
- Change: README: Settings opens from the "Choose which tools show" button at the top of the menu, next to the title (no longer a link at the bottom). The default order is now three sections: Who can see or do what (Why can a user see this record?, Where does a user get this permission?, Why can't this user see this field?, Who has this permission?, User access summary and comparison, Compare profiles, permission sets or groups, Why can't this user log in?), Problems and tickets (What broke since yesterday?, Error Tracer: read a debug log, Why does this case have this owner?, Will this email be delivered?, What breaks if this person leaves?, Did everything reach production?, Page details for a ticket), and Records, fields and setup (All fields of this record, Where is it used?, Field list for Excel, Search the Setup Audit Trail, Territory & role hierarchy, Einstein Activity Capture (email and calendar)); developer tools last. Describe the menu: a "Find a tool" box on a Salesforce tab (Enter opens the only match), section headings (only while each section's tools stay together in your order), one-line descriptions, developer tools in a closed "Developer tools (N)" fold, and on other tabs "Open a Salesforce page, then click this icon again." with titles only. files.md: tool-list.js exports `SECTIONS`, each main tool has a `section` and optional `keywords`, descriptions 12 words or fewer, order no longer "Page details and Error Tracer last"; menu-settings.js has pure `menuGroups`, `filterTools`, `demoOptions`; menu.js has the title-row Settings button, filter, headings, developer fold and the `menu.html?demo=1` demo (`&page=home`, `&devtools=1`, `&off=1`; ignored inside the extension). CLAUDE.md "Adding a tool" item 1: give a main tool a `section` from `SECTIONS`, a description of 12 words or fewer, and optional `keywords`.
- Deferred because: docs and READMEs are out of #247's scope.
- Belongs to: a tiny docs PR after #247 merges
- Added by: #247 project manager

### Error Tracer menu title in question style (#247)
- Date: 2026-12-15
- File(s): chrome-extension/shared/tool-list.js (title), shared/feedback.js (FEEDBACK_TOOLS label), .github/ISSUE_TEMPLATE/bug.yml and enhancement.yml, README.md, chrome-extension/README.md, root CLAUDE.md, chrome-extension/CLAUDE.md, tools/error-tracer/error-tracer.html if it repeats the title
- Change: the review (#245, finding 9) suggests renaming "Error Tracer: read a debug log" to a plain question, for example "Why did this fail? Read a debug log". All six places that name it change together (the test "tool list: every tool is named ..." checks them).
- Deferred because: the title change reaches files outside #247's scope; the group headings from #247 cover the mixed title styles meanwhile.
- Belongs to: #252 (error-tracer page) or a small PR of its own
- Added by: #247 project manager

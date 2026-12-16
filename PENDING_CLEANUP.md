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

### Where is it used?: "X of Y" on fully read place lines (#281)
- Date: 2026-12-16
- File(s): chrome-extension/tools/flow-usage/flow-usage-coverage.js (`statusText`), tests/flow_usage_tests.mjs
- Change: when a place reader returned `read`/`of` and everything was read, say the count too: "Checked all 10: 2 found" / "Checked all 10: none found" instead of "Checked: 2 found" / "Checked: none found" (the readers for validation rules, formula fields, lookup filters and workflow rules already return read and of). Also in `coverageCsvRows` / `coverageLines`: (a) the CSV Note column joins `kind` and `why`, and the #281 readers' `why` already starts with the kind ("Formula field; mentions it (text match); formula field; Industry on this object"), so either drop `kind` from the note when `why` starts with it or show `kind` on the page and drop it from `why`; (b) list the unread items by name in the ticket text and CSV (today only "3 failed"; the page names them).
- Deferred because: #281's scope allows only the slot registration in the shared flow-usage files; #282 to #284 and #286 add readers to the same slot.
- Belongs to: a small PR after #281 merges (or whichever of #282-#286 next touches flow-usage-coverage.js)
- Added by: #281 project manager

### audit-trail demo: drop the address hint (#251)
- Date: 2026-12-15
- File(s): chrome-extension/samples/audit_trail_demo.json
- Change: remove the last item of `hints` ("Add &fail=1 to the address to lose the connection part way, or &many=650000 for a very long list."); then the filter `!/&(fail|many)=/.test(h)` in tools/audit-trail/audit-trail.js start() can go.
- Deferred because: samples/ is outside #251's file list.
- Belongs to: a tiny PR after #251 merges
- Added by: #251 project manager

### Pages switch to the shared org line (#246)
- Date: 2026-12-15
- File(s): the `showOrg`/`orgKind` copies and demo lines in case-routing (both pages), compare-component, error-tracer, field-list, flow-check, flow-usage, hierarchy, import-records, page-details, query, recent-changes, record-access, record-fields (the `.js` file of each); then `shared/pack.css`. Done by #248: compare-groups, field-visibility, leaver-check, user-access, who-grants, who-has. Done by #249: eac, email-check, login-check. Done by #251: what-broke, go-live-check, audit-trail. Done by #252: hierarchy, flow-usage, field-list, error-tracer. Done by #253: query, import-records, recent-changes, flow-check, compare-component (compare-component keeps its own stricter `orgKind` in compare-component-logic.js for choosing sides; only its header line uses the shared one). Done by #250: case-routing (both pages), page-details, record-access, record-fields. No page writes "DEMO" any more, so only the `shared/pack.css` step is left.
- Change: replace each page's own `showOrg`/`orgKind` and its demo line with `showOrg(target, {org, host, dev})`, `showDemoOrg(target)` and `orgKind` from `shared/org-line.js` (one demo wording, "Demo: made-up data, no org connected"; "not known" uses `.badge.unknown`). what-broke gains the host and dev-server badge; import-records puts the name first. When no page writes "DEMO" any more, remove the `.badge.demo` lowercase trick (`text-transform` and `::first-letter`) from `shared/pack.css`.
- Deferred because: tool files are out of #246's scope; each page issue (#247 to #253) does its own pages.
- Belongs to: #247 to #253
- Added by: #246 project manager

### Sticky header on pages that change records (#246)
- Date: 2026-12-15
- File(s): tools/record-fields/record-fields.html, tools/login-check/login-check.html, tools/eac/eac.html, tools/import-records/import-records.css. Done by #249: login-check and eac. Done by #253: import-records (duplicate rule removed; its header was already sticky). Done by #250: record-fields. All three pages done; this entry can be deleted.
- Change: `<header class="top">` becomes `<header class="top sticky">` on the three pages (the style is now in `shared/pack.css`); delete the duplicate `header.top.sticky` rule from import-records.css.
- Deferred because: tool files are out of #246's scope.
- Belongs to: #249 (login-check, eac), #250 (record-fields), #253 (import-records)
- Added by: #246 project manager

### Pages use the shared search box, folds and disabled reason (#246)
- Date: 2026-12-15
- File(s): tools/record-access, recent-changes (own user lists); every page with a long intro or a demo panel; pages with a disabled run button (page-details, flow-check and the access tools not yet done). Done by #248: leaver-check and user-access user lists, who-grants `focusQuietly`, and the intro, demo fold and disabled reason on compare-groups, user-access, who-grants, field-visibility, who-has and leaver-check. Done by #249: the intro, demo fold and disabled reason on login-check, email-check and eac, and login-check's own user list. Done by #251: the audit-trail user list (makeCombo with renderUser), the demo folds on what-broke and audit-trail, and go-live-check's intro fold. Done by #252: the hierarchy switch label (`.seg-field`/`.seg-label`), flow-usage's "How this works" fold, field-list's demo fold and disabled reason on "Get the fields". Done by #253: the recent-changes user list (makeCombo with renderUser) and its disabled-button style, the demo folds on query, import-records, recent-changes, flow-check and compare-component, the disabled reasons on flow-check and recent-changes, and compare-component's kind switch (`.seg` with `.seg-field`/`.seg-label`). Done by #250: the record-access user lists (makeCombo with renderUser, closed until clicked or typed in) and its disabled reason on "Find out why", and page-details' disabled reason on "Copy for a ticket".
- Change: switch own user lists to `makeCombo` with `render: renderUser` and `empty: USER_NOT_FOUND` (shared/combo.js); leaver-check stops its list opening on load. who-grants can use `focusQuietly()` and drop the `close()` after focus (update the test regex). Intros: one sentence, the rest in `<details class="how"><summary>How this works</summary>...`; demo help in `<details class="demo-try"><summary>Things to try in this demo (n)</summary>...`, closed, under the intro. Disabled run buttons say why with `setDisabledReason` (shared/button-reason.js). Pressed `.seg` switches get a visible label with `.seg-field`/`.seg-label`. Local `.setup-link` overrides (login-check.css) and the recent-changes disabled-button style should be checked against the shared ones.
- Deferred because: tool files are out of #246's scope.
- Belongs to: #247 to #253
- Added by: #246 project manager

### Document the new shared helpers (#246)
- Date: 2026-12-15
- File(s): chrome-extension/docs/tools/files.md
- Change: add `shared/org-line.js` (`orgKind`, `describeOrgLine`, `showOrg`, `showDemoOrg`, `DEMO_TEXT`), `shared/button-reason.js` (`setDisabledReason`), and the new `combo.js` parts (`openOnFocus` default false, `focusQuietly`, `emptyHint`, `emptyBlank`, `renderUser`, `USER_NOT_FOUND`, and `afterPress` from #279: runs a box's blur work after a held mouse button is released) to the shared/ list.
- Deferred because: docs are out of #246's scope.
- Belongs to: the first page issue that adopts them, or a tiny docs PR after #246 merges
- Added by: #246 project manager

### Docs: developer tools wording (#253)
- Date: 2026-12-15
- File(s): chrome-extension/README.md (query lines 346, 366, 368; import-records lines 374, 381; recent-changes line 409; flow-check line 428; compare-component lines 447, 448), chrome-extension/docs/tools/import-records.md (line 17), chrome-extension/docs/tools/recent-changes.md (line 12), chrome-extension/docs/tools/compare-component.md (line 15)
- Change:
  - README query: line 346 "Choose **Ordinary data** or **Setup data (Tooling API)**" becomes "Choose **Business data** or **Setup data** (read through the Tooling API)" under the label "Which data?"; line 366 "**Queries you ran** in this page session ... Nothing is saved: closing the page clears the list." becomes "**Queries you ran here** (shown after the first run), kept only while the page is open."; line 368 footer becomes "Read-only: nothing in Salesforce is changed." (the refusal of "recently viewed" clauses stays in line 350). Demo help is a closed "Things to try in this demo (9)" fold; the key help is one line plus a closed "More about suggestions" fold.
  - README import-records: line 374 "**Update records that exist** (the usual choice)" becomes "**Update existing records** (usual)"; step 1 is "1. Choose what to do" with an "Object" box and a **Continue** button (was "Use this kind of record"); each step shows "Step n of 6"; line 381 "Download all rows with their result, or only the rows that were not saved" becomes "**Download CSV** (all rows with their result) or **Download CSV: rows not saved**"; the off note reads "Saving is turned off. Turn on "Allow changes to Salesforce" in Settings to preview and save. You can still load and check rows." with an **Open Settings** link; the new-Ids button is "Download CSV: new Ids so far"; footer "Read-only unless you turn on changes in Settings."; demo help is a closed fold grouped into Update and Create.
  - README recent-changes line 409: "**Download the list** gives a CSV for Excel; **Copy the list shown** gives plain text for a ticket." becomes "**Download CSV** gives a CSV for Excel; **Copy for a ticket** gives plain text for a ticket." Labels are now "Pick a period", "Period", "Choose dates", "To (including this day)", "Changed by (optional)", and in the results "Kind" and "Search"; the limits fold "Limits of this list (6)" is closed.
  - README flow-check line 428: "**Download all results (CSV for Excel)**" becomes "**Download CSV**". Until a flow is picked, "Check all N active flows" is the main button; heading "Pick a flow", search label "Search", one status line ending "Selected: ...", fold "What is checked (5 checks)".
  - README compare-component line 447: "**Only the changes, with a few lines around them**" / "**The whole thing**" / "**Ignore extra spaces, tabs and blank lines**" become "**Only the changes**" / "**Everything**" / "**Ignore spacing**"; line 448: "**Copy the differences**" / "**Download as .diff**" / "**Download as .txt**" become "**Copy for a ticket**" / "**Download (.diff)**" / "**Download (.txt)**". When exactly one other org is open it is picked by itself; step 2 is "2. Choose what to compare" with a "Kind" switch and "Search".
  - docs/tools/import-records.md line 17: "Go" becomes "Continue". docs/tools/recent-changes.md line 12: "Changed last by" becomes "Changed by". docs/tools/compare-component.md line 15: the option names as in README line 447; mention `onlyOtherOrg` (pre-selects the single other org).
- Deferred because: README and docs are outside #253's file list.
- Belongs to: a tiny docs PR after #253 merges
- Added by: #253 project manager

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
- Belongs to: a small PR of its own (not done in #252: outside its file list)
- Added by: #247 project manager

### eac docs: new button name and footer (#249)
- Date: 2026-12-15
- File(s): chrome-extension/README.md (lines 1121-1144, eac section: "Click **Pull data** (the button then reads **Pull data again**)" at 1121, "Open "Prepare a change" in the panel after "Pull data"" at 1123, "A new "Pull data" clears them" at 1124, "click Pull data again" at 1129, "click "Pull data again" after step 1" at 1132, "then click "Pull data again" to check the result" at 1138, "After Pull data again they can be offered again" at 1144); chrome-extension/docs/tools/eac.md (line 8 "the page: Pull data / Pull data again", line 10 "Pull data again keeps the choice", line 15 "(`tools/eac/`, "Pull data", no user needed", line 16 "until the data is pulled again" and "after Pull data again AND the tick"); chrome-extension/docs/tools/general.md (line 8: "Explain / Pull data do not shift between mousedown and mouseup")
- Change: "Pull data" / "Pull data again" become "Read the users" / "Read again". The eac footer is now "Read-only unless you turn on changes in Settings." The demo help is a "Things to try in this demo (N)" fold under the intro (was "Made-up people for the demo" at the bottom). login-check's footer is the same new read-only line and its demo hints are a closed fold. email-check's first screen is one panel with a "How this works" fold, its footer is "Read-only: nothing in Salesforce is changed.", and the demo option is "A normal org". The eac intro under the heading now reads "Also shows who is not connected, and who has access but is in no configuration. Takes a moment in a large org."; the "How to read the lists" fold is tighter.
- Deferred because: README and docs are out of #249's scope.
- Belongs to: a tiny docs PR after #249 merges
- Added by: #249 project manager

### Docs: new button and label names (#251)
- Date: 2026-12-15
- File(s): chrome-extension/README.md (line 660: "**Copy a summary** gives plain text for the morning call" in the what-broke section; line 689: "**Copy the list shown** puts up to 100 changes in plain text" in the audit-trail section), chrome-extension/docs/tools/audit-trail.md (line 16: hides "Which changes" ...)
- Change: "Copy a summary" becomes "Copy for a ticket" and sits under the answer; "Copy the list shown" becomes "Copy for a ticket"; "Which changes" becomes "Their part in the change". Also, where the README describes them: what-broke's answer is up to three lines and its first panel is "Choose the period"; go-live-check's step 2 is "2. Confirm From and To" with a "How this works" fold under step 1; audit-trail's heading is "Find a change" with Search on its own row and the person label "Person (leave empty for everyone)"; the three footers are "Read-only: nothing in Salesforce is changed."
- Deferred because: README and docs are out of #251's file list.
- Belongs to: a tiny docs PR after #251 merges
- Added by: #251 project manager

### Docs: setup look-up tools wording (#252)
- Date: 2026-12-15
- File(s): chrome-extension/README.md (hierarchy lines 109, 113, 116, 124, 128; flow-usage lines 47, 164, 168, 169, 233; field-list lines 462, 491; error-tracer line 309), chrome-extension/docs/tools/hierarchy.md, flow-usage.md (line 9), field-list.md (line 15), error-tracer.md (line 53)
- Change:
  - README hierarchy: line 109 the Territories / Roles switch is now labelled "Look at"; line 113 "The tree opens fully expanded" becomes "opens two levels deep (the top level and its children), like Setup > Roles; a branch picked from Find opens the branch and two levels below it"; line 116 the Find placeholder is now "Type part of a name, for example Sales" (search still matches API names); line 124 "Download for Excel (.csv)" becomes "Download CSV"; line 128 "Show users (next to "Show API names")" becomes "in the "Display:" group with "Show API names"".
  - docs/tools/hierarchy.md: add that the tree opens at depth 1 (`START_OPEN_DEPTH`) and a picked branch at depth 2 (`BRANCH_OPEN_DEPTH`), via `openToDepth`.
  - README flow-usage: "record Id" becomes "record ID" at lines 47, 164, 168, 169 and 233 (the other "record Id" hits, for example line 256, belong to other tools); mention the "Try: Account · Opportunity · Case" row (only objects the org has), the closed "How this works" fold, and the label "What do you want to find?". docs/tools/flow-usage.md line 9 "record Id" becomes "record ID".
  - README field-list: line 462 "(Enter picks the first match)" becomes: common objects (Account, Contact, Lead, Opportunity, Case) are listed first; Enter ticks and reads only when the text leaves exactly one object or exactly matches one label or API name; with several matches Enter does nothing. Line 491: the demo opens with a closed "Things to try in this demo (6)" fold. docs/tools/field-list.md line 15: common-first order with "Common" / "All other objects" headings, `enterTarget`, org line from shared/org-line.js.
  - README error-tracer line 309: the list shows a short local date with the zone once in the column title "When (your time, New York)"; a long result is cut to its first line with the full text on hover; a "Whose log" drop-down; "Hide logs that say Success" (a save that a validation rule stopped can still say Success); the "How to turn on a debug log" fold is closed unless the list is empty or fails. docs/tools/error-tracer.md line 53: the list uses `shortWhen` with the zone in the column title (`whenHeader`); the opened log and copied text still use `whenText`; Result uses `shortReason` (full text in the title); What ran uses `whatRanParts` ("A Salesforce page" with the path under it).
  - All four footers are now "Read-only: nothing in Salesforce is changed." The README and these four docs do not quote an old footer for these pages, so nothing to change there.
- Deferred because: README and docs are outside #252's file list.
- Belongs to: a tiny docs PR after #252 merges
- Added by: #252 project manager

### Preview download name in the change panel (#253)
- Date: 2026-12-15
- File(s): chrome-extension/shared/change-panel.js (the "Download old values (.csv)" button), plus the tests that expect that text
- Change: rename to "Download CSV: old values", to match the "Download CSV" rule from #246 (N5) used on import-records.
- Deferred because: shared/ is outside #253's file list.
- Belongs to: a small PR after #253 merges
- Added by: #253 project manager

### Docs: record tools wording (#250)
- Date: 2026-12-15
- File(s): chrome-extension/README.md (record-access lines 1160-1161 and 1388; page-details around lines 266 and 284; case-routing line 752), chrome-extension/docs/tools/record-access.md (lines 28 and 144), chrome-extension/docs/tools/record-fields.md (line 15), chrome-extension/docs/tools/case-routing.md (line 38), chrome-extension/docs/tools/page-details.md
- Change:
  - README record-access 1160-1161: with a record open, "Use a different record" shows the box; pasting a link or Id, pressing Enter or clicking "Use this record" loads it (and "Find out why" loads a record still in the box first). Then click **Find out why** (was **Explain**). Line 1388: "A second Explain" becomes "A second run of Find out why". Headings are "1. Choose the record" and "2. Choose who to look at".
  - docs/tools/record-access.md: lines 28 ("once per Explain") and 144 ("runs Explain again") say "Find out why"; add that the record box sits behind "Use a different record" when a record is chosen, `recordToLoad` in the logic file, and that the user lists use `makeCombo` with `renderUser`.
  - README page-details ~266: "click **Copy**" becomes "click **Copy for a ticket**"; ~284: the privacy paragraph matches the page's one line "Contains your org's details, never your session or cookies. Paste it only into your company's own ticket system." Keep "Nothing is sent anywhere and nothing is saved; the note is not kept." docs/tools/page-details.md: add the "Details for your ticket" heading, the preview line (`previewLine`) and `privacyText`.
  - README case-routing line 752 and docs/tools/case-routing.md line 38: "Download what is shown as a CSV for Excel" becomes "Download CSV". The all-rules page now starts with a "Back to one case" link; the case page's "See all case routing rules" link is at the end of "The case" panel; the box is behind "Use a different case" when a case is chosen.
  - docs/tools/record-fields.md line 15: "Copy and Download for Excel take the shown rows" becomes "Copy and Download CSV take the shown rows"; the header is sticky; demo help is a closed "Things to try in this demo (14)" fold; the box hint shows only when it applies.
  - All five pages use the shared org line and the standard footers ("Read-only: nothing in Salesforce is changed."; record-fields "Read-only unless you turn on changes in Settings.").
- Deferred because: README and docs are outside #250's file list.
- Belongs to: a tiny docs PR after #250 merges
- Added by: #250 project manager

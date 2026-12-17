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

### Error Tracer menu title in question style (#247)
- Date: 2026-12-15
- File(s): chrome-extension/shared/tool-list.js (title), shared/feedback.js (FEEDBACK_TOOLS label), .github/ISSUE_TEMPLATE/bug.yml and enhancement.yml, README.md, chrome-extension/README.md, root CLAUDE.md, chrome-extension/CLAUDE.md, tools/error-tracer/error-tracer.html if it repeats the title
- Change: the review (#245, finding 9) suggests renaming "Error Tracer: read a debug log" to a plain question, for example "Why did this fail? Read a debug log". All six places that name it change together (the test "tool list: every tool is named ..." checks them).
- Deferred because: the title change reaches files outside #247's scope; the group headings from #247 cover the mixed title styles meanwhile.
- Belongs to: a small PR of its own (not done in #252: outside its file list)
- Added by: #247 project manager

### Preview download name in the change panel (#253)
- Date: 2026-12-15
- File(s): chrome-extension/shared/change-panel.js (the "Download old values (.csv)" button), plus the tests that expect that text
- Change: rename to "Download CSV: old values", to match the "Download CSV" rule from #246 (N5) used on import-records.
- Deferred because: shared/ is outside #253's file list.
- Belongs to: a small PR after #253 merges
- Added by: #253 project manager

### CLAUDE.md "Adding a tool" for the new menu (#247)
- Date: 2026-12-17
- File(s): chrome-extension/CLAUDE.md ("Adding a tool", item 1)
- Change: give a main tool a `section` from `SECTIONS`, a description of 12 words or fewer, and optional `keywords`.
- Deferred because: agent instructions are behavior, so not in the tiny docs PR #310.
- Belongs to: #311 (full-path leftovers)
- Added by: #310 project manager

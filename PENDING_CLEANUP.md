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

### Error Tracer menu title in question style (#247)
- Date: 2026-12-15
- File(s): chrome-extension/shared/tool-list.js (title), shared/feedback.js (FEEDBACK_TOOLS label), .github/ISSUE_TEMPLATE/bug.yml and enhancement.yml, README.md, chrome-extension/README.md, root CLAUDE.md, chrome-extension/CLAUDE.md, tools/error-tracer/error-tracer.html if it repeats the title
- Change: the review (#245, finding 9) suggests renaming "Error Tracer: read a debug log" to a plain question, for example "Why did this fail? Read a debug log". All six places that name it change together (the test "tool list: every tool is named ..." checks them).
- Deferred because: the title change reaches files outside #247's scope; the group headings from #247 cover the mixed title styles meanwhile.
- Belongs to: a small PR of its own (not done in #252: outside its file list)
- Added by: #247 project manager

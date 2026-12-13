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

### Point developer and tester briefs at docs/tools/ (issue 205, step 3)
- Date: 2026-12-13
- File(s): .claude/agents/developer.md, .claude/agents/tester.md
- Change: where each says to read the package's README.md and CLAUDE.md, add "and, for a chrome-extension tool, `chrome-extension/docs/tools/<tool>.md`".
- Deferred because: issue 204 is changing developer.md and tester.md (open, in progress)
- Belongs to: claude/205-slim-extension-claude-md
- Added by: project-manager session for issue 205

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
small commit or PR through the normal developer, tester, manager flow. Delete the entry in the
same change.

## Open items

### Document the bundled fonts (shared/fonts) in the extension docs
- Date: 2026-12-08
- File(s): chrome-extension/CLAUDE.md, chrome-extension/README.md
- Change: in chrome-extension/CLAUDE.md "Folder layout and naming", add `fonts/` to the shared/ line (IBM Plex Sans and Mono, woff2, OFL 1.1 license files kept beside them; loaded by pack.css with relative @font-face rules; no outside URL) and note that pack.css is the "Case file" look (warm paper, ink, 4px corners; side A/B colors only for the two compared sides; --warn for caution). In chrome-extension/README.md's License section, add one sentence that the bundled IBM Plex fonts are third-party, under the SIL Open Font License 1.1, with their license files in shared/fonts/.
- Deferred because: issue #116's scope covered only the extension's stylesheets, page HTML and a new fonts folder; the docs were outside it.
- Belongs to: branch claude/unslop-look (PR for issue #116)
- Added by: project-manager session for #116


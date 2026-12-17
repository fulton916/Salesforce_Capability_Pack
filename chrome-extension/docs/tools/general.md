<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# General notes for every tool

## Verify against an org

- Live reload: `shared/livereload.js` in the repo polls the dev server (one failed request, then it stops; the browser logs that one request). `.github/workflows/release.yml` builds the zip from a staging copy and replaces that file with a no-op `startLiveReload`, so the release copy never makes the request and does not live reload. A development copy may log one failed request per page while the dev server is off (accepted). Permissions are `cookies`, `tabs`, `storage` (no `activeTab`; `tabs` covers `chrome.tabs.query`/`create`). Pickers: when the page moves focus into a picker box (`skipOpen`), the empty hint list is not opened, so "Find out why" and "Read the users" do not shift between mousedown and mouseup.

## Look, fonts and page wording (moved from "Folder layout and naming")

The look is called "Case file" (warm paper, ink, flat, 4px corners). Colors are tokens defined in `pack.css` for light and dark; `--a` / `--b` mean side A / side B of a comparison only; caution uses `--warn`, problems `--risk`, good `--good`.

Fonts are bundled with relative `@font-face` urls, never from an outside URL. Keep the license texts in `shared/fonts/` with the fonts (the OFL requires it) and do not add the pack's license header to them.

Page wording: every page says "Local dev server" for `?dev=1`, and "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab." when not connected (compare-groups adds ", or compare two saved group files"). Instructions never say "toolbar menu".

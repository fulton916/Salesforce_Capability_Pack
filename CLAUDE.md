<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Salesforce Capability Pack (repo guide for AI assistants)

A set of standalone Salesforce admin and translation tools. Each `sf-*` folder is a self-contained
package. Read the package's own `CLAUDE.md` before changing anything in it (for a `chrome-extension`
tool, also its `chrome-extension/docs/tools/<tool>.md`); this file does not repeat package specifics.
Never read a whole `README.md`: `chrome-extension/README.md` is over 300 KB. Search it with Grep and
read only the section you need (each tool has a `## <tool title>` section; `grep -n "^## "` lists them).

## Packages

Translation (CLI tools unless noted):
- `sf-translation-toolkit`: scope fields by permission set group, build and convert the translator workbook.
- `sf-safe-translation-push`: push translations to production without overwriting existing ones.
- `sf-translation-deploy-triage`: turn deploy/validate results into reports and scoped redeploys.
- `sf-translation-defect-repair`: find and repair defects a deploy does not report.
- `sf-translation-reconcile`: keep a workbook in line with the live org; targeted corrections.
- `sf-translation-field-notes`: documentation only (no code, no tests).

Org administration:
- `sf-country-state-codes`: CLI. Export State and Country/Territory picklists to Excel.
- `sf-territory-export`: CLI. Read-only Territory Management export to Excel.
- `sf-user-access-teardown`: CLI. Query, and only with `--execute` plus confirmation, remove user access.
- `sf-user-password-reset`: CLI. Send Salesforce's reset-password email to a list of users by clicking Reset Password in Setup (Playwright), with a read-only preflight, a dry run, `--confirm N`, `--prod` for production, and a check against the Setup Audit Trail.
- `chrome-extension`: the pack's main toolkit (formerly `sf-psg-compare`). A Chrome extension (plain ES modules, no build step) with a "Salesforce Capability Pack" toolbar menu. The one list of its tools (title and a one-line description each) is `chrome-extension/shared/tool-list.js`; which tool answers which question is in `chrome-extension/docs/tools/when-to-use.md`. This file does not repeat the names. Developer tools stay out of the menu until the person turns on "Show developer tools in the menu". All tools are read-only except "All fields of this record", "Edit a related list", "Import or update records", "Why can't this user log in?" and the Add list of "Einstein Activity Capture (email and calendar)", which can change something only while the switch for changes in Settings is on.

CLI tools are Python 3.10+ scripts using the Salesforce CLI (`sf` v2); most need `openpyxl`
(`pip install -r requirements.txt` in the package). Node is needed only for the extension's tests.

## Package layout

Every package has `README.md` (for people) and `CLAUDE.md` (for you). Beyond that:
- CLI packages: `scripts/` and offline `tests/`, plus synthetic `examples/` where useful (absent in `sf-country-state-codes`).
- `chrome-extension`: `manifest.json`, `menu.*`, `settings.*`, `shared/`, `tools/<tool>/` (page, `-read`, `-logic`), `dev/`, `samples/` and `tests/` (Node runner); no `scripts/` and no `examples/`.
- `sf-translation-field-notes`: `docs/` only; no scripts, tests or examples.

## Workflow

The main session is the project-manager agent (`.claude/settings.json`). The workflow steps are in
`.claude/agents/project-manager.md` and only there: the two paths (full and tiny), briefs, the bar,
commits, pull requests, merging, when to stop and ask, new work and `needs-decision` polls. The
developer and tester agents follow their own files in `.claude/agents/`.

## Releasing

Bump `version` in `chrome-extension/manifest.json`, merge, then push a tag `vX.Y.Z` equal to it.
`.github/workflows/release.yml` builds `salesforce-capability-pack-extension.zip` (extension files at the zip root,
plus LICENSE; no `tests/` or `dev/`) and attaches it to that tag's release, and fails if tag and version differ.
The workflow never deletes old releases; cleaning those up follows the owner's `license-setup` skill.

## Deferred edits

`PENDING_CLEANUP.md` lists edits that were put off because a session's scope kept it out of a file.
- Before planning, look at its "Open items" section. It is usually empty, and then there is nothing to do.
- If an open item's blocker is gone and it touches files you are changing anyway, do it. If it touches other files, say so in your report.
- If your own scope forbids a file you need to change, add an entry there. Do not just mention it in a chat report.

## Guardrails

The guardrails live here only. The agent files in `.claude/agents/` point to this section.

- Org-touching tools are read-only by default. Writes need a dry run, an explicit flag and a confirmation.
- No real org data, credentials, tokens, user lists or snapshots in the repo. Fixtures are synthetic.
- Each package stays self-contained: no imports across package folders.
- `chrome-extension` (every tool): read-only, except where a tool offers a change (the tools are listed above). Tools that offer a change can save it only while the person has turned on "Allow changes to Salesforce" in Settings (off by default). The only code that sends a change is `shared/org-write.js`: a preview and a typed confirmation first, two fixed requests, never a delete. It never changes users, with one narrow exception: on "Why can't this user log in?" a frozen user can be unfrozen and a locked-out user unlocked (named actions `unfreezeUser` and `unlockUser`, one user, true to false, nothing else), and on the Einstein Activity Capture page people can be added to one configuration (named action `addToEacConfiguration`: create only, `AssignedId` a user and `ConfigurationId` a 063, one configuration, nobody twice, at most 200; never a move or a remove; not tried in a real org yet). Live tests of changes only in a scratch org or dev org this chat claimed in the org tracker (no need to ask first), never in a client sandbox or production. Never inserts org data as HTML, runs no remote code, never stores the
  session id, and matches across orgs by API name, not Id. One exception: a fixed read-only Metadata API `readMetadata` request for allow-listed types (`shared/metadata-read.js`; today `SharingRules` for the record access page, and `AssignmentRules` and `EscalationRules` for the case routing page).
- `sf-user-password-reset` is the one package whose `run` writes (it clicks Reset Password in Setup). Its safeguards stay: read-only preflight, `--dry-run`, `--confirm N`, `--prod`, the list fingerprint, the username check on every page, the stop after 3 failures, resume. Assistants never run `run` without the user's go-ahead for that plan and count.
- Where an assistant may write to an org while testing: only test data and test setup in a scratch org or dev org this chat claimed in the org tracker (no need to ask first). This holds for the developer and the tester alike. Never a client sandbox or a production org. An assistant reads only from an org named in its brief or by the user. A package's own go-ahead rule for a real deploy or run still applies.
- The changed package's tests pass before a commit; CI is green before merge.

## Tests

Run from the package folder: `python tests/run_tests.py` (Python packages), `node tests/run_tests.mjs`
(`chrome-extension`). For one extension tool: `node tests/run_tests.mjs <word>` runs only the test files
whose name contains the word.

The rule: locally, run only the tests for what you changed (developer and tester alike). CI runs the
full suite on the pull request, so CI is the full run. Never run a package's full suite or another
package's suite locally.

All packages at once: CI (`.github/workflows/tests.yml`) runs every package's offline tests on each pull request and on pushes to main:
Python packages on Ubuntu with 3.10 and 3.12, plus Windows with 3.12 (UTF-8 mode off), all packages in each job; `chrome-extension` on Node 20. No org or secrets needed. The loop over the packages is in that file; don't run it locally.

Extension dev server: `python chrome-extension/dev/dev_server.py --no-org`, then
`http://127.0.0.1:8780/tools/compare-groups/compare-groups.html?demo=1` (or `--target-org <alias>` with `?dev=1`).

Extension pages are used in desktop Chrome only. Use ui-principles Part B. For layout changes include about 1280px and 1024px.
For the full matrix include both themes and all applicable desktop widths. Phone widths are not checked.

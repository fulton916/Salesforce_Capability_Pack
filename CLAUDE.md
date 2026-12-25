<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Salesforce Capability Pack (repo guide for AI assistants)

A set of standalone Salesforce admin and translation tools. Each `sf-*` folder is a self-contained
package. Read the package's own `README.md` and `CLAUDE.md` before changing anything in it; this
file does not repeat package specifics.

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
- `chrome-extension`: the pack's main toolkit (formerly `sf-psg-compare`). A Chrome extension (plain ES modules, no build step) with a "Salesforce Capability Pack" toolbar menu. What each tool does is in `chrome-extension/CLAUDE.md` and `chrome-extension/README.md`; this file only names them. Main tools: "Compare profiles, permission sets or groups", "What broke since yesterday?", "User access summary and comparison", "Einstein Activity Capture (email and calendar)", "Territory & role hierarchy", "Why is this account in this territory, or not?", "Why can a user see this record?", "Record Finder", "All fields of this record", "Edit a related list", "What happens if I change this account's owner?", "What happens if I merge these accounts?", "Where is it used?", "Field list for Excel", "Opportunity stage map", "Forecast setup check", "Page details for a ticket", "Why did this fail?", "Where does a user get this permission?", "Why can't this user see this field?", "Why can't this user log in?", "Who has this permission?", "What breaks if this person leaves?", "Will this email be delivered?", "Search the Setup Audit Trail", "Did everything reach production?" and "Why does this case have this owner?". Developer tools (off until the person turns on "Show developer tools in the menu"): "Run a query (SOQL)", "Import or update records", "What changed recently, with package.xml", "Check a flow for common problems" and "Compare one flow, class or rule between two orgs". All are read-only except "All fields of this record", "Edit a related list", "Import or update records", "Why can't this user log in?" and the Add list of "Einstein Activity Capture (email and calendar)", which can change something only while the switch for changes in Settings is on.

CLI tools are Python 3.10+ scripts using the Salesforce CLI (`sf` v2); most need `openpyxl`
(`pip install -r requirements.txt` in the package). Node is needed only for the extension's tests.

## Package layout

Every package has `README.md` (for people) and `CLAUDE.md` (for you). Beyond that:
- CLI packages: `scripts/` and offline `tests/`, plus synthetic `examples/` where useful (absent in `sf-country-state-codes`).
- `chrome-extension`: `manifest.json`, `menu.*`, `settings.*`, `shared/`, `tools/<tool>/` (page, `-read`, `-logic`), `dev/`, `samples/` and `tests/` (Node runner); no `scripts/` and no `examples/`.
- `sf-translation-field-notes`: `docs/` only; no scripts, tests or examples.

## Workflow

The main session is the project-manager agent (`.claude/settings.json`). Definitions are in
`.claude/agents/`; the full steps are in `project-manager.md`. Work takes one of two paths:
- **Full path** (the default): the manager plans and writes task briefs; a developer agent codes; a
  tester agent checks independently and reports PASS/FAIL with evidence; the manager reads the diff
  and approves. The manager looks up the org facts a brief needs (read-only, in the named org)
  before writing it, and parts that touch different files go to developers in parallel. The
  developer does one quick page look (one width, demo mode); the tester does the full page checks
  (every width, theme, view and mode).
- **Tiny path**, only for wording, docs, or a small fix in one package with no new behavior
  (agent instructions and guardrails count as behavior): one developer makes the change and runs
  the tests for what changed in that package, and the manager reads the diff and approves. No separate tester, no bar, no issue needed. Never tiny: anything that writes to an
  org, `sf-user-password-reset`, sign-in or session handling, manifest permissions, `shared/` files,
  or how org data is shown on a page. If unsure, use the full path.

On both paths, only work whose tests pass is committed, and it goes in through a pull request. The manager
merges it itself, without asking, once it is approved, the branch is up to date, and CI is green
(CI is the full test run); it stops and asks the user first for deletions, permission or security changes,
production or shared orgs, secrets, unfixable failures or conflicts, work beyond its issue, or doubt
(full list in `project-manager.md`). It asks in the chat; when the user is away, the question goes to
the Project Command Center as a `needs-decision` poll on the issue, and for that list the work waits
for the answer. It then tells the user in one line what merged. The user can say
"wait" in the chat and that wins. Direct pushes to main happen only when the user asks.
After a merge, a session does not pull the main project folder; the Project Command Center
fast-forwards it automatically, and the session's report says "the Command Center will update the
main folder".
When new work turns up, the session gives the user a paste-ready prompt in the chat and files the
GitHub issue at the same time, with the same prompt in the body under `## Paste-ready prompt`. A
session that starts work on an issue first marks it `in-progress`. Any other question the user has
not answered within 30 minutes, or that comes up between 22:00 and 08:00, goes to the Command Center
as a `needs-decision` poll. The full steps are in `project-manager.md`.
Planned work is one GitHub issue per feature, labelled `enhancement` (bugs: `bug`) plus
`group: <area>` for the part of the pack it touches, and its pull request closes it.
Developers never commit or push; testers never edit. On the full path, briefs for anything people see
or use name a bar (the best available alternative to compare against, not just the thing being
replaced); bug fixes and wording have none. The tester, who is not given the developer's
self-assessment, picks ours or the bar and names the biggest gap (or, if ours wins, our biggest
remaining weakness). At most 3 rounds; after that the manager decides (merge with a follow-up issue
for what remains, or one more round) and writes why in the PR. A failing offline test, guardrail or
acceptance criterion is never merged.

Releasing: bump `version` in `chrome-extension/manifest.json`, merge, then push a tag `vX.Y.Z` equal to it.
`.github/workflows/release.yml` builds `salesforce-capability-pack-extension.zip` (extension files at the zip root,
plus LICENSE; no `tests/` or `dev/`) and attaches it to that tag's release, and fails if tag and version differ.
It never deletes old releases; that cleanup stays manual.

## Deferred edits

`PENDING_CLEANUP.md` lists edits that were put off because a session's scope kept it out of a file.
- Read it before planning any work.
- If an open item's blocker is gone, propose doing it (or do it, if it touches the same files).
- If your own scope forbids a file you need to change, add an entry there. Do not just mention it in a chat report.

## Guardrails

The guardrails live here only. The agent files in `.claude/agents/` point to this section.

- Org-touching tools are read-only by default. Writes need a dry run, an explicit flag and a confirmation.
- No real org data, credentials, tokens, user lists or snapshots in the repo. Fixtures are synthetic.
- Each package stays self-contained: no imports across package folders.
- `chrome-extension` (every tool): read-only, except where a tool offers a change (the tools are listed above). Tools that offer a change can save it only while the person has turned on "Allow changes to Salesforce" in Settings (off by default). The only code that sends a change is `shared/org-write.js`: a preview and a typed confirmation first, two fixed requests, never a delete. It never changes users, with one narrow exception: on "Why can't this user log in?" a frozen user can be unfrozen and a locked-out user unlocked (named actions `unfreezeUser` and `unlockUser`, one user, true to false, nothing else), and on the Einstein Activity Capture page people can be added to one configuration (named action `addToEacConfiguration`: create only, `AssignedId` a user and `ConfigurationId` a 063, one configuration, nobody twice, at most 200; never a move or a remove; not tried in a real org yet). Live tests of changes only in a throwaway Developer Edition org the user named. Never inserts org data as HTML, runs no remote code, never stores the
  session id, and matches across orgs by API name, not Id. One exception: a fixed read-only Metadata API `readMetadata` request for allow-listed types (`shared/metadata-read.js`; today `SharingRules` for the record access page, and `AssignmentRules` and `EscalationRules` for the case routing page).
- `sf-user-password-reset` is the one package whose `run` writes (it clicks Reset Password in Setup). Its safeguards stay: read-only preflight, `--dry-run`, `--confirm N`, `--prod`, the list fingerprint, the username check on every page, the stop after 3 failures, resume. Assistants never run `run` without the user's go-ahead for that plan and count.
- Tester runs against a live org are read-only and only on the org the user named.
- The changed package's tests pass before a commit; CI is green before merge.

## Tests

Run from the package folder: `python tests/run_tests.py` (Python packages), `node tests/run_tests.mjs`
(`chrome-extension`). For one extension tool: `node tests/run_tests.mjs <word>` runs only the test files
whose name contains the word.

The rule: while working, run only the tests for what you changed. The tester's round 1 runs the
changed package's full suite once; a later round runs only the tests for what the fix touched. CI is
the full run. Never run another package's suite.

All packages from the repo root (CI runs this on every pull request; don't run it locally):

```bash
for d in sf-country-state-codes sf-safe-translation-push sf-territory-export \
         sf-translation-defect-repair sf-translation-deploy-triage \
         sf-translation-reconcile sf-translation-toolkit sf-user-access-teardown sf-user-password-reset; do
  echo "== $d"; (cd "$d" && python tests/run_tests.py) || echo "FAILED: $d"
done
echo "== chrome-extension"; (cd chrome-extension && node tests/run_tests.mjs) || echo "FAILED: chrome-extension"
```

CI (`.github/workflows/tests.yml`) runs every package's offline tests on each pull request and on pushes to main:
Python packages on Ubuntu with 3.10 and 3.12, plus Windows with 3.12 (UTF-8 mode off), all packages in each job; `chrome-extension` on Node 20. No org or secrets needed.

Extension dev server: `python chrome-extension/dev/dev_server.py --no-org`, then
`http://127.0.0.1:8780/tools/compare-groups/compare-groups.html?demo=1` (or `--target-org <alias>` with `?dev=1`).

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
- `chrome-extension`: the pack's main toolkit (formerly `sf-psg-compare`). Chrome extension (plain ES modules, no build step). "Salesforce Capability Pack" toolbar menu with these tools, all read-only except "All fields of this record", "Import or update records", "Why can't this user log in?" and the Add list of "Einstein Activity Capture (email and calendar)", which can change something while the switch for changes in Settings is on: "Compare profiles, permission sets or groups" (PSG Compare; shows what one permission set group, permission set or profile gives (for a group, which permission set inside it gives each thing), or compares two of the same kind, also with a saved file from another org; custom permissions are their own area), "What broke since yesterday?" (a morning page: what failed in this org since yesterday, in plain words (flows, background jobs, data loads, deployments, failed sign-ins) and what needs attention now (approvals waiting on inactive people, limits, integrations that went quiet), with a summary to copy), "User access summary and comparison" (looks up or compares users' access, in one org or the same person across two orgs open in the browser; also shows a user's Einstein Activity Capture connection), "Einstein Activity Capture (email and calendar)" (its own tool: who is in each configuration, or in one configuration, who is not connected, downloads for Excel, and text to paste into Salesforce Inspector to add users to a configuration (move and remove work through the Einstein Activity Capture permission assignments, not verified in a real org); with the switch for changes on, its Add list can also be saved from the page (named action `addToEacConfiguration`, up to 200 people into one configuration, never a move or a remove; not tried in a real org yet)), "Territory & role hierarchy" (shows the whole territory or role tree, narrows it to one branch, exports it for Excel), "Why can a user see this record?" (explains how one user, or why one of two users, can see the record open in the tab), "All fields of this record" (every field of the record open in the tab, or of a pasted Id: labels, readable values, API names, search, copy and CSV; never shows a field it could not read as empty), "Where is it used?" (finds the flows, Apex, page layouts, validation rules and other places that use an object, a field or a record Id), "Field list for Excel" (pick one or more objects and get every field with type, description, help text, required, picklist values and last change; search, filter, CSV or Excel text; read-only; description and last change come from `FieldDefinition`, and a read that failed says "Could not be read", never "no description"; on request it also counts, for one object at a time, how many records have a value in each field, and for a checkbox how many are checked (only the records the person can see, GET only; a field that cannot be counted, or a count that failed or timed out, says so and is never shown as 0)), "Page details for a ticket" (copies who you are, which org and which page, as plain text for a support ticket), "Error Tracer: read a debug log" (reads an existing debug log and says what failed, where and for which user; never sets a trace flag), and "Where does a user get this permission?" (for one user and one permission, lists every profile, permission set and group that gives it, what muting removes and what only counts after activation, and copies the answer for a ticket), "Why can't this user log in?" (for one user: inactive, frozen, locked out, the last failed sign-in and why, the profile's login hours and IP ranges, recent sign-ins, the passkey rule for privileged users, and a copy for a ticket; can unfreeze a frozen user or unlock a locked-out one, one user at a time, after a preview and confirmation; never says "fine" for a part it could not read), "Who has this permission?" (the same question the other way round: every active user who has one permission and how each gets it, with counts by profile, permission set or group; read from the permission side in chunks with Stop; CSV and a copy for a ticket), and "What breaks if this person leaves?" (before deactivating someone: what will stop working because it runs as them or waits on them, and what needs a new owner, with what it did not check; read-only, GET and SELECT only, plus the existing fixed `readMetadata` for `AssignmentRules` and `EscalationRules`), and "Will this email be delivered?" (lists the sender domains that are not verified (DKIM key or Authorized Email Domain) and the flows and email alerts that use them; a look-up box, CSV and a copy for a ticket; checks the setup, not actual delivery, never calls a domain "not verified" when the DKIM keys or authorized domains could not be read), and "Search the Setup Audit Trail" (reads Setup's audit trail for a period and lets you search and filter it on the page, so no file download is needed; copies one entry or the shown list for a ticket, or downloads it as CSV), and "Did everything reach production?" (after a go-live: two orgs open in the browser, from and to, with production as to; lists flows active in from but missing or not active in to, validation rules missing or switched off, scheduled jobs missing, paused or ended, and custom fields missing or that no profile or permission set can read; only differences, hideable rows, CSV; a list it could not read is "not compared", never a difference), and "Why does this case have this owner?" (starts from a case: owner history, the active case assignment rule and which entry matches today, the active escalation rule and which entry matches today (and which owner changes it could explain), flows that may set the owner, Omni-Channel routing; never states a rule or flow as the cause unless the data shows it), and "Run a query (SOQL)" (the first developer tool, off until the person turns on "Show developer tools in the menu": a query box with suggestions, the rows in a table, CSV and Excel text; plain SELECT only) and "Import or update records" (a developer tool: updates existing records or creates new ones from pasted rows or a CSV file, only through the preview and the shared change panel, while the switch for changes is on) and "What changed recently, with package.xml" (a developer tool: the components changed in a period or by one person, grouped by kind with who and when; tick some and copy or download a package.xml with the right member names, or a CSV; lists the kinds it could not read; read-only, GET only), and "Check a flow for common problems" (a developer tool: pick one flow or all active flows and get the risky steps found by five checks of its own: records read or changed inside a loop, steps with no path for errors, record Ids typed in, an old API version, no description; each finding names the step, why it matters and what to do; a flow it cannot read is "could not be checked", never clean; CSV; read-only, GET only), and "Compare one flow, class or rule between two orgs" (a developer tool: pick one Apex class, Apex trigger, flow or validation rule and see its two versions from two orgs open in the browser side by side, matched by API name, changed lines marked and folded, spacing and flow canvas positions optional; a side that is missing or could not be read (managed code is hidden by Salesforce) is never shown as a difference or as "the same"; copy or download the differences for a ticket; read-only, GET only).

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
  that package's offline tests, and the manager reads the diff and approves. No separate tester, no bar, no issue needed. Never tiny: anything that writes to an
  org, `sf-user-password-reset`, sign-in or session handling, manifest permissions, `shared/` files,
  or how org data is shown on a page. If unsure, use the full path.

On both paths, only passing work is committed, and it goes in through a pull request. The manager
merges it itself, without asking, once it is approved, the branch is up to date and re-tested, and
CI is green; it stops and asks the user first for deletions, permission or security changes,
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

- Org-touching tools are read-only by default. Writes need a dry run, an explicit flag and a confirmation.
- No real org data, credentials, tokens, user lists or snapshots in the repo. Fixtures are synthetic.
- No imports across package folders.
- `chrome-extension` (every tool): read-only, except where a tool offers a change (the tools are listed above). Tools that offer a change can save it only while the person has turned on "Allow changes to Salesforce" in Settings (off by default). The only code that sends a change is `shared/org-write.js`: a preview and a typed confirmation first, two fixed requests, never a delete. It never changes users, with one narrow exception: on "Why can't this user log in?" a frozen user can be unfrozen and a locked-out user unlocked (named actions `unfreezeUser` and `unlockUser`, one user, true to false, nothing else), and on the Einstein Activity Capture page people can be added to one configuration (named action `addToEacConfiguration`: create only, `AssignedId` a user and `ConfigurationId` a 063, one configuration, nobody twice, at most 200; never a move or a remove; not tried in a real org yet). Live tests of changes only in a throwaway Developer Edition org the user named. Never inserts org data as HTML, no remote code, never stores the
  session id, matches across orgs by API name, not Id. One exception: a fixed read-only Metadata API `readMetadata` request for allow-listed types (`shared/metadata-read.js`; today `SharingRules` for the record access page, and `AssignmentRules` and `EscalationRules` for the case routing page).
- `sf-user-password-reset` is the one package whose `run` writes (it clicks Reset Password in Setup). Its safeguards stay: read-only preflight, `--dry-run`, `--confirm N`, `--prod`, the list fingerprint, the username check on every page, the stop after 3 failures, resume. Assistants never run `run` without the user's go-ahead for that plan and count.

## Tests

Run from the package folder: `python tests/run_tests.py` (Python packages), `node tests/run_tests.mjs`
(`chrome-extension`). For one extension tool: `node tests/run_tests.mjs <word>` runs only the test files
whose name contains the word. All packages from the repo root:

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
`http://127.0.0.1:8765/tools/compare-groups/compare-groups.html?demo=1` (or `--target-org <alias>` with `?dev=1`).

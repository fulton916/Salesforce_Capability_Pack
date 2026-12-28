# Salesforce Capability Pack

Chrome tools for Salesforce admins (compare permission set groups, check user access, trace errors and more), plus command-line tools for translations and org exports.

## Get the Chrome extension

[**Download the extension (zip)**](https://github.com/fulton916/Salesforce_Capability_Pack/releases/latest/download/salesforce-capability-pack-extension.zip). No sign-in is needed.

1. Unzip it into a folder you will keep (Windows: right-click, **Extract All**). Chrome loads the extension from that folder, so do not move or delete it. You should see `manifest.json` directly inside the folder.
2. In Chrome, open `chrome://extensions` (Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right). A company-managed browser may block it; if so, ask IT.
4. Click **Load unpacked** and pick the folder from step 1.
5. Pin it: puzzle-piece menu, then the pin next to **Salesforce Capability Pack**.
6. Open a Salesforce tab where you are logged in, click the icon and pick a tool.

- "Manifest file is missing or unreadable" means you picked a folder that does not have `manifest.json` directly inside.
- If the tools are greyed out, the tab you are on is not a Salesforce page.

To update: download the zip again, unzip it over the same folder, then click the reload arrow on the extension in `chrome://extensions`. Tool tabs left open from before the reload stop working, so open the tool again from the icon.

### The tools

They use the Salesforce login you already have. They are read-only unless you turn on "Allow changes to Salesforce" in Settings (off by default). Five tools can use it, each after a preview and your confirmation: **All fields of this record** (change a value that is not on the page layout), **Edit a related list** (change values in one related list of a record, for example the Contacts of an Account, and save them together), **Import or update records** (a developer tool: correct many records, or create new ones, from a file), **Why can't this user log in?** (unfreeze or unlock the user you looked up, one user at a time) and **Einstein Activity Capture (email and calendar)**, which can add the people on its Add list to one configuration (up to 200 at a time; never a move or a remove). That add has not been tried in a real org yet.

- **Compare profiles, permission sets or groups**: see what one group, permission set or profile gives (for a group, which of its permission sets gives each thing), or how two of the same kind differ, also with a saved file from another org.
- **User access summary and comparison**: see what a user can access, compare two users (or the same person in two orgs).
- **What broke since yesterday?**: see in plain words what failed in this org since yesterday (flows, background jobs, data loads, deployments, failed sign-ins) and what needs attention now (approvals waiting on inactive people, limits, quiet integrations), with a summary to copy for the morning call.
- **Einstein Activity Capture (email and calendar)**: see who is in each configuration (or in one configuration) and who is not connected, download the lists for Excel, and prepare adds, moves and removes as text for Salesforce Inspector. With "Allow changes to Salesforce" on, the Add list can also be added from the page, after a preview and your confirmation (not tried in a real org yet: add one person first and check in Setup).
- **Territory & role hierarchy**: see the whole tree, narrow it to one branch, export it for Excel.
- **Why is this account in this territory, or not?**: open an account (or paste its Id) and see which territory rule matched it, or which rule line failed and the account's value there, with a summary to copy for a ticket. Read-only.
- **Did everything reach production?**: after a go-live, compare two orgs open in your browser and list the flows, validation rules, scheduled jobs and custom fields that did not arrive or arrived switched off; hide what is expected to differ and download the rest for Excel.
- **Why can a user see this record?**: explain who can see the record open in the tab, and why.
- **Record Finder**: type part of a name, number or phone and find the record without writing a query. Pick an object, choose which text and phone fields to search (text formulas too), and click a result to open it; phone numbers match with or without dashes, spaces and brackets. Up to 50 results, and it says when there are more. Read-only.
- **All fields of this record**: see every field of the record open in the tab (or of a pasted record Id), including those not on the page layout, with readable values and API names; search, copy and download for Excel.
- **Edit a related list**: open one related list of a record as a table (up to 200 rows), change values in place, and save them all at once after a review. Off unless "Allow changes to Salesforce" is on in Settings.
- **What happens if I change this account's owner?**: open an account (or paste its Id), choose how you will change the owner and tick the same boxes Salesforce offers, and see what moves, what stays and what is removed (the account team, the teams on open opportunities, manual shares), with counts and the option that decides each line. Read-only: it never does the transfer.
- **What happens if I merge these accounts?**: open an account (or paste two or three account Ids), pick the account you will keep, and see before you merge which field values would be lost, which related records move, are combined, are removed or are left behind, and whether Salesforce would refuse the merge. Read-only: it never merges.
- **Where is it used?**: find the flows, Apex, page layouts, validation rules and other places that use an object, a field or a record Id.
- **Field list for Excel**: pick one or more objects and get every field with its type, description, help text, required setting, picklist values and last change; search, filter (custom fields only, fields with no description) and download a CSV that Excel opens correctly.
- **Opportunity stage map**: every opportunity stage with its probability and forecast category, and which sales processes and record types use it, in one table; points out stages in no sales process, inactive or deleted stages still on open opportunities, and probability and forecast category worth a second look; download a CSV. Read-only.
- **Forecast setup check**: for an admin who looks after forecasting: roles and territories with no forecast manager, forecast managers who are inactive, inactive users still allowed to forecast, and people with no quota for the current month or quarter, each with where to fix it in Setup; download a CSV. Read-only.
- **Page details for a ticket**: copy who you are, which org and which page, to paste into a ticket.
- **Why did this fail?**: see what failed, where and for which user.
- **Where does a user get this permission?**: find every profile, permission set and group that gives a user one permission.
- **Why can't this user see this field?**: pick a user, an object, a record type and a field, and find the one thing that hides it (object access, field access, record type, page layout or Lightning page).
- **Why can't this user log in?**: find out why a user cannot sign in (inactive, frozen, locked, login hours, IP address, verification) and what to do. With "Allow changes to Salesforce" on, it can also unfreeze or unlock that user.
- **What breaks if this person leaves?**: before you deactivate someone, list what stops working (scheduled jobs, dashboards, integrations, approvals) and what needs a new owner (reports, queues, default owners, flows, open records). It lists what it did not check too.
- **Who has this permission?**: list every active user who has one permission, and how each one gets it.
- **Will this email be delivered?**: find the sender addresses Salesforce will not send from because their domain is not verified, and the flows and email alerts that use them. It checks the setup; it does not know whether an email was delivered.
- **Search the Setup Audit Trail**: find who changed what in Setup, without downloading a file.
- **Run a query (SOQL)** (a developer tool, off until you turn on "Show developer tools in the menu"): write a query with suggestions, see the rows, and download them as CSV or copy them into Excel.
- **Import or update records** (a developer tool, off until you turn on "Show developer tools in the menu"; saving also needs "Allow changes to Salesforce" in Settings): correct existing records or create new ones from an Excel sheet or a CSV file. It matches columns to fields, checks every row, shows a preview, saves, and tells you what happened to each row (with the new Id of every record it created). Rows from "Run a query (SOQL)" can be taken over, for updating only.
- **What changed recently, with package.xml** (a developer tool, off until you turn on "Show developer tools in the menu"): pick a period and, if you want, a person, and get the components that changed (fields, rules, layouts, Apex, flows, profiles, permission sets and more) grouped by kind with who changed each last and when. Tick the ones you want and copy or download a package.xml with the right names, or a CSV of the list. It lists the kinds it could not read, and it only reads.
- **Check a flow for common problems** (a developer tool, off until you turn on "Show developer tools in the menu"): pick one flow, or check every active flow, and get the risky steps: records read or changed inside a loop, steps with no path for errors, record Ids typed into the flow, an old API version and a missing description. Each finding names the flow and the step, says why it matters and what to do, and the list downloads as a CSV for Excel. Flows it cannot look inside (installed packages) are listed as "could not be checked", never as fine. It only reads.
- **Compare one flow, class or rule between two orgs** (a developer tool, off until you turn on "Show developer tools in the menu"): is it the same in production? Pick two orgs open in your browser, then one Apex class, Apex trigger, flow or validation rule, and see the two versions side by side with the changed lines marked and the unchanged parts folded. Things are matched by API name, not Id. Something missing in one org, or that could not be read (Salesforce hides the code of installed packages), is said in words and never shown as a difference. Copy the differences for a ticket or download them. Read-only.
- **Why does this case have this owner?**: start from a case and see its owner history, which active case assignment rule entry matches it today, which active escalation rule entry matches it today, the flows that may set the owner, and the Omni-Channel routing.

More detail, and the access your Salesforce user needs, is in the [extension README](chrome-extension/README.md).

## Command-line tools

Each folder is self-contained. They need the Salesforce CLI (`sf` v2) and Python 3.10+; most also need `pip install -r requirements.txt` inside the folder. Each README says which step, if any, writes to the org (default is read-only or dry run).

| Package | What it does |
|---|---|
| [sf-translation-toolkit](sf-translation-toolkit/) | Scope fields by permission set group; build the translator workbook and turn it into a deploy payload. Needs the community Sunny Day CLI plugin (`sf sday psg2csv`); see its README. |
| [sf-safe-translation-push](sf-safe-translation-push/) | Push translations to production without overwriting existing ones. |
| [sf-translation-deploy-triage](sf-translation-deploy-triage/) | Turn deploy results into reports and redeploy only what failed. |
| [sf-translation-defect-repair](sf-translation-defect-repair/) | Find and repair defects a deploy does not report. |
| [sf-translation-reconcile](sf-translation-reconcile/) | Keep a workbook in line with the live org; targeted corrections. |
| [sf-translation-field-notes](sf-translation-field-notes/) | Documentation only: lessons on Salesforce translation behaviour. |
| [sf-country-state-codes](sf-country-state-codes/) | Export State and Country/Territory picklists to Excel. |
| [sf-territory-export](sf-territory-export/) | Read-only Territory Management export to Excel. |
| [sf-user-access-teardown](sf-user-access-teardown/) | Query user access and, only with `--execute` plus confirmation, remove it. |
| [sf-user-password-reset](sf-user-password-reset/) | Send Salesforce's reset-password email to a list of users by clicking Reset Password in Setup, with a read-only preflight, a dry run, a confirm count and a check against the Setup Audit Trail. Needs Playwright. |

The translation tools fit one flow: toolkit, then defect-repair and triage, then safe-push, then reconcile.

## Report a bug or suggest an improvement

A free GitHub account is needed to file.

- [Report a bug](https://github.com/fulton916/Salesforce_Capability_Pack/issues/new?template=bug.yml)
- [Suggest an improvement](https://github.com/fulton916/Salesforce_Capability_Pack/issues/new?template=enhancement.yml)

The extension has the same two links built in. Describe problems with made-up names. Do not paste usernames, record data, org IDs, session IDs or screenshots that show org data.

## Safety

The Chrome extension is read-only unless you turn on "Allow changes to Salesforce" in its Settings (off by default; only the tools named in its README can change anything, each after a preview and your confirmation). Command-line tools that can write (production metadata, user access, password resets) default to read-only or dry run, and their READMEs say which step writes. Rehearse in a sandbox first; check the "not tested" notes in each README.

## For contributors

- Each `sf-*` folder is a self-contained package with a `README.md` (people) and `CLAUDE.md` (AI assistants). `chrome-extension` has `shared/`, `tools/` and `tests/`. No package imports from another.
- Test data is made up. No real org data, credentials, tokens or user lists in the repo.
- Offline tests: `python tests/run_tests.py` in a Python package (needs `openpyxl`), `node tests/run_tests.mjs` in `chrome-extension`. CI runs them all on every pull request.
- The work is done with AI assistant roles (manager, developer, tester); see [CLAUDE.md](CLAUDE.md). Releases are built by `.github/workflows/release.yml`.
- The bar-and-pick review loop in `.claude/agents/project-manager.md` is adapted from gauntlet-loop (github.com/robonuggets/gauntlet-loop).

## License

Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify, or
distribute this software without written permission. See [LICENSE](LICENSE).

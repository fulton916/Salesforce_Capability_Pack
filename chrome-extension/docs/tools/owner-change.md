<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# What happens if I change this account's owner?

## What happens if I change this account's owner? (issue 329)

A read-only page, `tools/owner-change/owner-change.html`, id `owner-change`. For one account it lists, with counts, what moves to a new owner, what stays and what is removed, for the way the owner will be changed and the boxes that will be ticked there, and says which option decides each line. The menu passes the record open in the tab (`?record=`); an account runs by itself, anything else gets a plain message. Links `shared/pack.css`, `shared/user-picker.css` and adds `owner-change.css`. Files: `owner-change-logic.js` (pure), `-read.js`, `-demo.js`, page `owner-change.js`. Tests: `tests/owner_change_tests.mjs`. The bar: Salesforce's own Change Account Owner window (boxes and one sentence, no counts; it never says the account team, opportunity teams or manual shares are deleted, and never lists what stays).
- **Facts** (`sf-owner-change/1`): `{readAt, apiVersion, versionListFailed, objectListRaw, stopped, account: {id, name, ownerId, ownerName, ownerActive}, newOwner: {id, name, isActive: true | false | null} | null, parts: {<id>: {state, raw?, object?, rows? | n?}}}`. `PARTS` (logic) is the list of parts and their words; `partQueries` (reader) has one query for each. `state` is `read`, `unreadable`, `stopped` (not reached after Stop) or `off` (the object is not in `describeGlobal`, or Salesforce answered INVALID_TYPE: the feature is not turned on or the user cannot see it; only for objects that can be off, such as teams, splits, orders, the share objects, assets, notes, attachments and files). For Contact, Opportunity, Case, Contract, Task and Event (every org has them) a missing object, or INVALID_TYPE, can only mean the user cannot see it, so the part is `unreadable` with a raw text naming INVALID_TYPE; the same holds for a dependent part such as `tasks:opportunities`. `parts.newOwner` is there only when a new owner was chosen. The reader gets the chosen person's name (`readOwnerFacts(api, {accountId, newOwnerId, newOwnerName})`); when the read of that user fails or is stopped, `newOwner` is still `{id, name, isActive: null}` (null: not checked), shown as "Name (could not check whether this user is active)", with no "inactive" warning. "Already owns" needs no read and still shows.
- **Reader** (`readOwnerFacts`): GET only, 6 reads at a time, no row limit. Only the account read is fatal; a 401 stops everything. Rows fewer than `totalSize` count as a failed read. A subquery cannot be combined with OR, so activities, notes and attachments are asked once per place (account, cases, contracts, orders, contacts, opportunities) and the logic drops doubles by Id. `Task.AccountId` is empty for a task on a case, so those come from `WhatId IN (SELECT Id FROM Case ...)`.
- **Logic**: `movement(facts, route, ticks)` works out which records get the new owner; `analyze(facts, {route, ticks})` builds the lists from it and is called again on every tick (nothing is read again). `ROUTES` holds the three ways and Salesforce's exact box labels. A tick is remembered by key when the way changes (the boxes both screens have share a key); `ticksFor` drops those the way does not have.
- **Rules kept:**
  - Which record moves is decided in the logic, never in a query.
  - A part that could not be read is named in the lists it could belong to, the counts say "at least", the headline starts "This is not a full answer", and the CSV name ends `-not-complete`. A kind with nothing goes in "None on this account" only when it was read completely.
  - What depends on an unread part is not guessed: orders on an unread contract, teams, splits, shares and activities on unread opportunities. A contract or order status other than the ones in the table is treated the same way.
  - `off` is a named sentence: never a 0, never a failure. It is only for features that can be off; a missing Contact, Opportunity, Case, Contract, Task or Event is a gap ("This is not a full answer").
  - The note that the current owner is inactive is on the page, in the copy and in the file. An empty current owner name is printed as "name not available".
  - With splits on, the opportunity's owner has a team row of their own. It is counted apart, not as a member who is removed.
  - Manual shares on contacts, opportunities and cases that stay are one line of their own ("may also be removed"), outside the total.
  - The new owner only changes the warnings (inactive, or already the owner), so choosing one does not read the account again.
  - "What this did not check" (`NOT_CHECKED`) is always shown, copied and in the CSV. Notes made with the newer Notes (file type SNOTE) are counted there, not under files.
- **Copy for a ticket** and **Download CSV** (`List, What, Count, Why / what happens, Decided by`; note rows for the account, the way, the ticked boxes, what could not be checked and what was not checked) describe the way and boxes chosen at that moment. Account team members are listed by name and role.
- Demo: `?demo=1` (Example Corp has everything, Sample Ltd has teams and splits off and a failed read, Quiet Industries has an inactive owner; Jordan Former is an inactive new owner). `?dev=1` works with the dev server, also with `&record=<account Id>`.

### What was measured (developer org, 2026-12-21)

OLD is the current account owner; "others" is anyone else. The page's words come from this table; do not add a rule from memory.

| Record | Change Owner window | Mass Transfer Records | Plain update (REST 45 and 67, Apex, a flow) |
|---|---|---|---|
| Account | moves | moves | moves |
| Contacts of OLD | move | move | stay |
| Contacts of others | stay | stay | stay |
| Open opportunities of OLD | move | move | stay |
| Open opportunities of others | move only with the "owned by others" box | same | stay |
| Closed opportunities of OLD | move only with the closed box | same | stay |
| Closed opportunities of others | stay | stay | stay |
| Open cases of OLD | move with the open cases or the all cases box | move with the open cases box | stay |
| Closed cases of OLD | move with the all cases box | move with the closed cases box (only closed ones) | stay |
| Cases of others | stay | stay | stay |
| Contracts of OLD, Draft or InApproval | move | move | stay |
| Contracts of OLD, Activated; contracts of others | stay (no box moves them) | stay | stay |
| Draft orders of OLD with no contract, or on a contract that moves | move | move | stay |
| Draft orders of OLD on an activated or someone else's contract; activated orders; orders of others | stay | stay | stay |
| Open tasks and not yet started events of OLD | move when the record they are on (WhatId) or the contact they name (WhoId) moves | same | stay |
| Completed tasks, started or past events, activities of others | stay | stay | stay |
| Classic notes and attachments of OLD | move with the record they are on | same | stay |
| Notes and attachments of others; files; assets; child accounts | stay | stay | stay |
| Account team | deleted, unless the keep box is ticked | same | deleted; no option (API version 44 kept it) |
| Opportunity team, open opportunities that move | deleted, unless the keep box is ticked (OLD then stays on it with read access) | same | not touched |
| Opportunity team, closed opportunities that move | kept; OLD stays on it with read access | with the keep box: as in the window; without it: not tested, the page says so | not touched |
| Splits, open opportunities that move | the old opportunity owner's split passes to the new owner, the others stay | without the keep box all are deleted and the new owner gets 100%; with it, as in the window | not touched |
| Splits, closed opportunities that move | unchanged | with the keep box: every split keeps its percentage, the old owner's too, and the new owner is added at 0%; without it: not tested, the page says so | not touched |
| Manual shares on the account | deleted, whatever is ticked | same | deleted |
| Manual shares on contacts, opportunities and cases that move | deleted, whatever is ticked | same | not touched |
| Manual shares on contacts, opportunities and cases that stay | varied: contacts' and closed opportunities' usually went; others' open opportunities', and cases' with no case box ticked, did not | same | not touched |

An inactive new owner is refused (`INACTIVE_OWNER_OR_USER`), and the window's search does not find inactive users.

How it was measured: the results per box come from the API's own transfer options, which gave the same result as the window when no box was ticked. The window itself was run with nothing ticked and with everything ticked. Mass Transfer was run with nothing ticked and with everything ticked.

### Not tested live

- The new owner already being on the account team or an opportunity team, or having a split (NOT_CHECKED says so; the page counts them like the other members).
- Mass Transfer of closed opportunities without the keep opportunity team box. Salesforce's help page says their team is kept, but this was not tested. The page states no result for their team or splits: it names them as "Could not be checked", says it was not tested, and says that ticking the keep box keeps them (measured).
- Person accounts, notes made with the newer Notes, territories, and accounts with very many records.
- A current owner who is inactive. The rules were tested with an active current owner; the page says so in a note.
- The real toolbar path and the cookie session. The page's own queries were run live through the dev server in the developer org on 2026-12-21: the forecast matched the real result in 10 of 10 changes (a plain update; the window with nothing ticked, with each box alone, with open + all cases, and with all six ticked; these used the API's transfer options).

### Not done

- Completed tasks, past events and other people's activities are counted by `AccountId` only, so those on cases are not in the count (the page says so). Archived activities are not counted.
- An activity's further contacts (more than one name on a task or event) are not looked at: only `WhoId`.
- Manual shares on orders, and custom objects under the account, are not read.

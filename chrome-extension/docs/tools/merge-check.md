<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# What happens if I merge these accounts?

## What happens if I merge these accounts? (issue 332)

A read-only page, `tools/merge-check/merge-check.html`, id `merge-check`. For 2 or 3 duplicate accounts it shows, while the merge can still be stopped, which field values would be lost for the account that is kept, which related records move, are combined, are removed or are left behind, and whether Salesforce would refuse the merge. GET only: no merge button, no change is sent, nothing is stored. Desktop widths only; light and dark come from `pack.css`. Files: `merge-check-logic.js` (pure), `-formula.js` (pure: the validation rule formulas), `-read.js`, a made-up org for the demo, page `merge-check.js`. Tests: `tests/merge_check_tests.mjs`. The bar: Salesforce's own Merge Accounts screen (choose the principal record, one column per account, one choice per field). It shows only fields on the page layout, no counts of related records, and tells you about a blocker only after you press Merge.

- **Page.** Panel "Choose the accounts": Account 1, Account 2, Account 3 (optional), each an Id or a link (15 and 18 character forms are the same account). `?record=` (how the toolbar menu opens the page) fills the first and moves to Account 2, with no message unless that record is not an account; `?accounts=id,id,id` fills all and runs (with more than 3, the first 3 are filled in and nothing runs). The same account twice, an Id that is not an account, or fewer than 2 get a plain message by the field. Then "Which account will you keep?" (each choice with name, owner, created date and "N values would be lost, M related records would move"; the first is chosen at first; changing it reads nothing), the headline, "Salesforce will refuse this merge" (only with blockers) and "Check before you merge", "Validation rules on the kept account" (only when the list was read and has rules; see below), "Fields that differ", "Related records", "What this did not check", folded "Technical details", Copy for a ticket, Download CSV, read time and API version.
- **Words.** "kept account" and "duplicate". The page shows no certainty it does not have.
- **Facts** (`sf-merge-check/1`). Each part has a state: `read`, `unreadable` (with the raw text), `stopped` (not reached after Stop) or `off` (the object is not there). A part that was not read is never a 0 and never an all-clear. The parts are `layout`, `hierarchy`, `rules`, `access`, `team`, `territories`, `roles`, `shares`, `files`, `groups`, `partners`, `approvals` and `relations`; each count of a lookup is a "kind" with its own state. A part that is `off` is named in one plain sentence on the page (under "Related records"), in the copied text and in the CSV ("Contacts to Multiple Accounts is not turned on in this org (or you cannot see it), so related contacts were not looked at."). It is not a failure and does not make the answer partial.
- **Reader.** GET only through `shared/sfconn.js`, 6 reads at a time. Only the account read and a 401 are fatal; everything else fails on its own and is named.
  1. The newest API version; describe Account. The accounts with `SELECT FIELDS(ALL) FROM Account WHERE Id IN (...) LIMIT 3`; if that is refused, the field names are split so that each address stays under 9,000 characters. Never a record GET (it would change Recently viewed). A missing account is named; fields that did not come back are named, never counted as the same.
  2. The names behind lookups that differ (one query per object, by key prefix from `describeGlobal`). A name that cannot be read shows the Id.
  3. `describe/layouts` for the page layout of the account's record type (`012000000000000AAA` without one). One call; if the list comes back without the layouts (several record types), one more call for that record type. Address parts count through their compound. If it fails, the page says the layout could not be checked and marks nothing.
  4. Related records from `describe.childRelationships`, without names ending `ChangeEvent`: one grouped count per object and field, or one `COUNT()` per account when grouping is refused (`MALFORMED_QUERY` or `INVALID_FIELD`). Object and field names are checked before they go into a query. In the test org 106 of 117 grouped counts worked. Some are not asked because they only show something counted elsewhere (ActivityHistory, OpenActivity, AttachedContentDocument, CombinedAttachment, NoteAndAttachment, ProcessInstanceHistory, AccountUserTerritory2View, ObjectUserTerritory2View, Task.WhatId, Event.WhatId, PaymentMethod, AccountPartner, Partner.AccountToId, FeedItem, FeedComment, ContentVersion.FirstPublishLocationId); others because Salesforce does not let them be counted by account (FlowExecutionErrorEvent, RecordActionHistory, OutgoingEmail, PendingOrderSummary). Both are listed, folded, with the reason. Any other error means "could not be counted", named. The field is added to a line's name ("Asset: Account") only when more than one lookup of that object is counted; a kind that was never counted and has no label read shows the API name in brackets ("Device (AccountId)"). A trailing " ID" is dropped from the label of a lookup, on fields and on related records ("Owner", "Parent Account", "Asset Provided By"). Some kinds have a plain name instead of the object's label: Child accounts, Chatter posts and tracked changes, Followers, Field history, Topics, Personal labels, Entries in duplicate record sets. External Record Share Staged Record is counted this way too.
  5. Rows, not counts, where the rule depends on the row: account team (with its unique custom fields), territory associations, contact roles, manual shares (with the access levels that the `AccountShare` describe lists: `AccountAccessLevel`, `OpportunityAccessLevel`, `CaseAccessLevel` and, where the org has it, `ContactAccessLevel`), file links, Chatter group records, partners, approvals and related contacts (`AccountContactRelation`).
  6. The accounts above each account in the hierarchy, five levels per query, up to the top, a loop or 50 levels (the page says when it stops there).
  7. The active validation rules on Account (Tooling API, with `Id`), then one query per rule, `SELECT Id, Metadata FROM ValidationRule WHERE Id = '...'` (Salesforce gives `Metadata` only to a query that returns one record), 6 at a time, with no limit on the number of rules. The formula is `Metadata.errorConditionFormula`. Each rule is `{id, name, message, formulaState: "read" | "unreadable" | "stopped", formula, raw}`: a failed formula affects only its rule, Stop leaves the rest "stopped", and a 401 is fatal. An empty or missing formula in a successful answer (managed package rules hide it) is "read" with an empty formula.
  8. The current user's access to the accounts (`UserRecordAccess`): no Delete on a duplicate, or no Edit on the kept account, is a warning.

  A name that cannot be read (of a linked record or an owner) also makes the answer partial.
- **Logic.** `analyze(facts, keepId)` and `summaries(facts)` (the lines next to the choices), plus the copy text and the CSV.
  - Raw values are compared. null, undefined and "" are empty; false and 0 are values. Compound parents are skipped. A value is lost when a duplicate's non-empty value differs from the kept account's. One field counts once, even if both duplicates lose a value.
  - Id, IsDeleted, MasterRecordId, SystemModstamp, LastModifiedDate and ById, LastActivityDate, LastViewedDate, LastReferencedDate and PhotoUrl are not in the lost list; one line says system fields are not compared (the record Id, the last modified, viewed and activity dates, and other system fields). Formula fields are a folded group, "worked out again after the merge". Created date and Created By get one line with the date the kept account will show. Encrypted text fields "cannot be compared".
  - A field hidden from the person by field-level security is not in the describe, so it is never compared or named. With no lost value the headline and the line next to each choice say "No value you can see would be lost" ("No value you can see and that was read" when the answer is partial).
  - A duplicate's Parent Account that is one of the accounts in the merge is not a lost value (that account is the kept one, or is deleted): the cell says "(an account in this merge)", and the row is only under "All fields that differ" unless another account's value is lost.
  - A record that points at a duplicate through two fields is counted once for each field, and "What this did not check" says so. When the `ExtlRecShrStagedRecord.AccountId` count was read, the `ParentRecordId` line is kept but not added to the number that would move; when it was not read, that line counts like any other.
  - Manual share warning: only people or groups who really lose something, in two groups: no share by hand on the kept account ("lose the access shared by hand"), or more access on a duplicate than the kept account gives (order None, Read, Edit, All, in any of the access levels). Both say it is about sharing by hand only.
  - Kinds that could not be counted are each named once, under "Related records" (in the CSV, "Not counted"); "What this did not check" has one line with their number. When more than 10 were not reached because of Stop, the page folds them into one list with the count in its title.
  - Validation rules: see "Validation rules on the kept account" below. A rule that would refuse is a refusal like the others, so the headline, its tone and the lines next to the choices follow. Without a refusal the headline says the kept account passes all N active rules with the values it has now, or how many pass and how many could not be worked out, so Salesforce may still refuse the merge (the tone is then "unsure"); with exactly one rule it says "the only active validation rule" in both cases. A line next to a choice that has no refusal ends with how many rules could not be worked out ("2 validation rules could not be worked out."); it says nothing about rules that pass.
  - A kind with 0 on every duplicate goes to "None on the duplicates", only when it was read completely. A standard object that is not in the tested lists is "Expected to move (Salesforce says related records do), not tested". Custom objects use the tested custom rule. The kept account's own records are never counted as moving. A merged account that sits below a duplicate is not counted under "Child accounts": it is deleted, or it is the kept account.
  - The external record share staged record refusal is read from the object's `AccountId` lookup. When two or more of the merged accounts each have one, whichever account is kept, it is one refusal that names those accounts. If they could not be read, the page says it could not be checked whether two of these accounts each have one.
  - Person account and partner account refusals are shown as "Salesforce says".
  - **Related contacts:** a contact related (directly or not) to more than one of the merged accounts is a blocker that names the contact, the accounts and which relationship to remove (an indirect one; a direct one is the contact's own account). Other (not direct) relationships of the duplicates are listed as moving, with their roles (measured, below). "Related contacts" is listed under "None on the duplicates" only when no relationship row, direct or not, belongs to a duplicate. If they could not be read, the page says it could not be checked whether a shared contact makes Salesforce refuse the merge; it says the same for the unique team field when the account team, or its field list, could not be read. The rule is in one small function.
- **Fields that differ:** one column per account, the kept one first, marked "Kept". Every lost value carries the word "Lost", not only a color. Rows where the kept account is empty and a duplicate has a value come first ("Kept account is empty"). Filters: "Only values that would be lost" (default) or "All fields that differ", and text on the label or API name. A field that is not on the kept account's page layout, or is read-only there, is marked (never the owner: it is not known that the merge screen hides it): Salesforce says its merge screen does not show those fields and always keeps the kept account's value, so copy the value to the kept account first. Long text is shortened on the page and complete in the CSV.
- **What this did not check** is always shown, copied and in the CSV: that a validation rule marked "Could not be worked out" may still refuse the merge, and that the other marks use the values the kept account has now; flows and triggers on Account and what they do; campaign members, partner and portal users, person accounts and territories assigned by a rule (not tested); that a record pointing at a duplicate through two fields is counted twice; that fields the person cannot see are not compared, and a duplicate's value in one of them would be lost too; records the person cannot see; and that the tests used Apex, not Salesforce's merge screen.
- **CSV** sections: Summary, Refusals, Checks, Validation rules (rule, mark, message, why, formula; the copied text has the same without the formula), Fields (formula and encrypted fields included), Related records (with a "None on the duplicates" row), Not counted (what could not be counted, and the lookups not asked on purpose), Not checked (what could not be checked, the parts that are off, and the fixed list). The name ends `-not-complete` when something could not be read.
- Demo (`?demo=1`, made-up data) has three sets, each with a "Show" button under "Things to try in this demo": Example Corp (three accounts with a bit of everything), Sample Ltd (a refused merge where keeping the other account changes the answer, also for a validation rule) and Quiet Industries (two accounts where several reads failed or are off, one of them a rule's formula). In Example Corp one rule's mark changes with the kept account. The data is in `merge-check-demo.js`.

### Validation rules on the kept account (issue 343)

A merge saves the kept account, so an active validation rule it breaks refuses the merge (measured, below). A formula is TRUE when the record is bad. Each active rule gets one mark: **Would refuse the merge** (TRUE), **Passes** (FALSE) or **Could not be worked out**. A rule that could not be worked out is never shown as passing. The panel sits after "Check before you merge": refusals first, then unknown, then passes; each with the name, the mark as a word, the message, the reason ("why") and the folded formula. A formula the person opened stays open when they switch the kept account (matched by rule Id); a new read starts with all closed. In the "why", line breaks and runs of spaces in a value are shown as one space (the comparison uses the value as it is); the copied text and the refusal line do the same for the rule's error message. The marks use the kept account's values as they are now: picking a duplicate's value on the merge screen, or a flow or trigger that changes a value before the rules run, can change the result. Switching the kept account reads nothing again. A formula that was unreadable or stopped is also a gap (the answer is then not full, with the raw text under Technical details).

`evaluateRule(formula, {fields, values, notReturned})` in `merge-check-formula.js` parses the formula itself (no `eval`), never throws, and works in three values (true, false, unknown). A formula that does not parse completely, or nests more than 100 deep, is unknown. Read: `/* */` comments; text in double or single quotes with only `\"`, `\'` and `\\` escapes; numbers; TRUE and FALSE; names with dots and `$`; function calls; `= == <> != < <= > >= && || ! & + - * / ^` (function and field names in any letter case; `&&` and `||` mixed without parentheses is not worked out, see below; a minus written directly on a number is a number).

**Worked out, and nothing else:**

- `AND`, `OR`, `NOT`, `&&`, `||`, `!`.
- A checkbox on its own, and a checkbox `=` or `<>` TRUE or FALSE.
- `ISBLANK(field)` for text, long text, phone, email, URL, number, currency, percent, date, date and time, time, lookup and Id fields, and `ISBLANK(TEXT(picklist))`.
- `ISPICKVAL(picklist, "text")`, with `""` for blank.
- `TEXT(picklist) = / <> "text"`.
- String, phone, email, URL and short text area (up to 255 characters, not rich text) fields `= / <>` a text.
- Number (int, double) and currency fields with all six comparisons against a number, either side first.

**Could not be worked out**, on purpose:

- A blank value (or an empty text in the formula) in a comparison. Blanks were measured in one test org (below); the page still leaves them, on purpose. `ISBLANK` and `ISPICKVAL` do handle blanks.
- `&&` and `||` mixed at the same level without parentheses (`a || b && c`, `a && b || c`): in one test org `&&` was worked out before `||` (below), but the page still leaves a mix, on purpose. The whole rule is unknown wherever the mix sits (inside a function, parentheses or `NOT`), even when another part would decide. With parentheses (`a || (b && c)`), one of the two operators alone, or `AND()` and `OR()` around them, it is worked out.
- Two texts that differ only in letter case or in spaces and line breaks (letter case was measured in one test org, below; the page still leaves both, on purpose).
- Percent fields in a comparison (the API gives 50, a formula sees 0.5).
- Formula and roll-up fields (they are worked out again at the merge).
- System fields, the created and last modified fields, the activity and viewed dates, `IsPartner`, `IsCustomerPortal`.
- Encrypted fields, compound fields, a field that is not in the describe (perhaps hidden by field-level security), a field Salesforce did not return.
- Text with `<` or `>`, lookup and Id fields in a comparison, picklists without `TEXT` or `ISPICKVAL`, two fields compared with each other, numbers of more than 15 digits.
- `ISNULL`, `ISNEW`, `ISCHANGED`, `PRIORVALUE`, `IF`, `CASE`, date comparisons and date functions, `$User`, `$Profile`, `$Permission` and every other global, fields on other records, `NULL`, every other function, calculations and joined text, types that do not match, wrong numbers of values.

`AND` with a FALSE part is FALSE, and `OR` with a TRUE part is TRUE, even when another part is unknown. The exception: when an unknown part could fail while running (it has a calculation, or a function outside `AND OR NOT ISBLANK ISNULL ISPICKVAL TEXT ISCHANGED ISNEW PRIORVALUE BEGINS CONTAINS INCLUDES LEN TODAY NOW`), the whole `AND` or `OR` is unknown.

The evaluator has offline tests, and its marks were compared with Salesforce's answer in one developer org (see "Live checks").

Measured there on 2026-12-25, for forms the page still leaves as "Could not be worked out" (one test org, on purpose):

- `ISPICKVAL` ignores letter case (`ISPICKVAL(Industry, "banking")` is true for Banking). Text `=` does not ("hello world" is not equal to "Hello World").
- An empty text or picklist: `= "x"` is false and `<> "x"` is true. An empty text `= ""` is true.
- An empty number: every comparison tried was false (`= 0`, `<> 0`, `< 1`, `> -1`, `>= 100`, `100 <=`, `= 12.5`, `< 12`, `> 12`).
- `ISCHANGED` and `ISNEW` are false on the kept account when its values do not change.
- `&&` is worked out before `||` (`TRUE || FALSE && FALSE` is true).
- A roll-up field is described with `calculated: true`.

### What was measured (developer org, 2026-12-21)

Real merges run with Apex. The page's words come from this table; do not add a rule from memory.

| Subject | Result |
|---|---|
| Field values | The kept account keeps its own value for every field, also when it is empty. A duplicate's value is lost unless it is picked on the merge screen (or set on the kept account first). |
| Created Date | Becomes the oldest of the merged accounts. |
| Unique fields | Taking a duplicate's value of a unique field works. |
| Owner | The kept account's owner stays; the duplicate's owner is not added to the account team. |
| Standard records that move | Contact, Opportunity (open, closed won and closed lost), Case (open and closed), Contract (draft and activated), Order, Asset (AccountId, AssetProvidedById, AssetServicedById), Task and Event (AccountId and WhatId; open and closed tasks), Note, Attachment, files (ContentDocumentLink), EmailMessage.RelatedToId, Entitlement, ServiceContract, WorkOrder, Quote, ReturnOrder, FulfillmentOrder, child accounts (Account.ParentId), AccountContactRole, Partner, AssociatedLocation, RecordAction, Payment, PaymentAuthorization, Refund, CardPaymentMethod, DigitalWallet, AlternativePaymentMethod, ServiceAppointment.AccountId, ExtlRecShrStagedRecord, Lead.ConvertedAccountId |
| Custom objects | A lookup (optional, required, or with a lookup filter that the kept account does not meet) and a master-detail that does not allow reparenting: all move. |
| Automation on moved records | Validation rules and Apex triggers on the moved child records do not run (tested with a rule against changing the account, and a Contact trigger). |
| Account team | A duplicate's member who is not on the kept account's team is added, with role, access and custom team fields. A user already on the kept account's team keeps the kept account's row and the duplicate's row is dropped. The same user on both duplicates only: one row stays, one of the two (the one from the duplicate created first in 2 of 2 tests). |
| Territories assigned by hand | Added to the kept account (ObjectTerritory2Association, AssociationCause `Territory2Manual`); the same territory on both stays once. |
| Contact roles | Move; the same contact with the same role on both stays once. A "primary" tick on a duplicate's role that moved was gone afterwards. |
| Files and Chatter groups | A file linked to both stays once. Chatter group records (CollaborationGroupRecord) move; the same group stays once. |
| Partners | Partner rows between the kept account and a duplicate, and between two duplicates, are deleted; the others move, also when both had the same partner (it is then there twice). |
| Manual shares of the duplicates | Deleted, not moved (AccountShare, RowCause Manual), even when the kept account has none for that user. The kept account's own stay, at their own level: with the same user on both (Read on the kept account, Edit on the duplicate), the kept account's share stays at Read. |
| Chatter and followers | The duplicates' posts and tracked changes (AccountFeed) are removed. Their followers (EntitySubscription) are deleted, not moved. |
| Approvals | A pending approval of a duplicate is gone, and so is the history of a finished one (ProcessInstance). The kept account's own stays. |
| Duplicate record items | The duplicates' DuplicateRecordItem rows are removed. |
| Field history | A duplicate's history (AccountHistory) stays with the deleted account; the kept account gets only one `accountMerged` row. |
| Left pointing at the deleted account | ContactPointEmail, ContactPointPhone, ContactPointAddress (ParentId), ContactRequest (WhatId), TopicAssignment (EntityId), UserDefinedLabelAssignment (ItemId, personal labels) and ServiceAppointment.ParentRecordId (its AccountId does move): not moved, not deleted, and still so when checked again later. |
| Refused: hierarchy | The kept account is below a duplicate (child or grandchild): `CIRCULAR_DEPENDENCY`. Clearing the parent as part of the merge does not help; clear or change it before. A duplicate below the kept account, or one duplicate below the other, is fine. |
| Refused: validation rule | The kept account does not meet an active validation rule on Account (the merge saves it). A duplicate that breaks a rule is fine. |
| Refused: unique team field | A custom unique field on Account Team Member holds a value on a duplicate's team row whose user is not on the kept account's team: `DUPLICATE_VALUE`. |
| Refused: staged share records | Two of the merged accounts each have an ExtlRecShrStagedRecord (External Record Share Staged Record), whether or not one of them is the kept account: `DUPLICATE_VALUE` (one per account). |
| Triggers on Account | The duplicates' delete triggers run, then the kept account's update triggers and validation rules. |
| Undelete | Undeleting a duplicate from the Recycle Bin brings back the account and its Chatter posts, but not its contacts, opportunities, team, followers or custom records. A merge cannot be undone. |

#### Related contacts (Contacts to Multiple Accounts)

Measured on 2026-12-25 in a scratch org with Contacts to Multiple Accounts on, with real merges run from Apex (`Database.merge`) and made-up accounts. K is the kept account, D a duplicate, Other an account that is not merged. "Direct" is the contact's own account (`IsDirect`); the relationships are `AccountContactRelation` records.

| The contact is | Result |
|---|---|
| 1. Direct on K, indirect on D | Refused. After removing the D relationship, the merge works. |
| 2. Direct on D, indirect on K | Refused. After removing the K relationship it works; the contact and its direct relationship move to K. |
| 3. Indirect on K and D (direct on Other) | Refused. After removing D's it works; K's relationship stays. |
| 4a. Three accounts, not on K: direct on D1, indirect on D2 | Refused. After removing D2's it works; the direct relationship moves to K. |
| 4b. Three accounts, not on K: indirect on D1 and D2 (direct on Other) | Refused. After removing D2's it works; D1's relationship moves to K. |
| 5. Indirect on one duplicate only (direct on Other) | Works. The relationship moves to K: same record Id, still not direct, roles kept. The contact's own account stays Other. |
| Direct on that one duplicate | Moves with its direct relationship, roles kept. |
| 6. Direct on K, inactive relationship on D (`IsActive` false, end date in the past) | Refused too. |

Every refusal has the status code `MERGE_FAILED` and the message "Can't merge accounts. These accounts have the same related contact. Remove the redundant account–contact relationships and then try merging again."

### Salesforce says, not tested

- At most 3 accounts per merge.
- Merging needs Delete on accounts and being an administrator, the owner, or above the owner in the role hierarchy.
- Business accounts and person accounts cannot be merged with each other. Person accounts with portal users cannot be merged.
- When a partner account is merged with an account that is not a partner, the partner account must be kept.
- Lightning cannot merge accounts in relationship groups.
- Territory assignment rules run on the kept account only if the page layout ticks that box by default.
- Shown under "Check before you merge" only when they can matter: a team member with more access than you to one of the accounts means you need Modify All Data on accounts (when any account has a team member); the owner cannot be changed when a partner account is merged with a non-partner one; rule-based territories are removed from the kept account when "Exclude from territory assignment rules" is ticked on it; accounts with site users (a user's `AccountId` is one of them) need the Manage External Users permission, the same type of site, and the account with the site users kept.
- The brands of duplicates go to the Recycle Bin (shown for an `AccountBrand` line, "Removed with the duplicates", not tested).
- Created By, like Created Date, comes from the oldest account (not measured: the same user created all test accounts).
- The merge screen does not show fields that are not on the page layout or are read-only there, and keeps the kept account's value.

Sources: Salesforce Help `sales.account_merge_considerations.htm` and `sales.account_merge_lex.htm`, and the SOAP API `merge()` documentation.

### Not tested live

- Salesforce's merge screen itself (the merges were run with Apex).
- Campaign members, partner and portal users, person accounts, and territories assigned by a rule.
- The real toolbar path and the cookie session.
- Validation rule marks (issue 343): Stop, an expired session, encrypted, percent and rich text fields, email fields, managed package rules, and flows or triggers that change a value.

### Live checks

- The page's own reads were run live through the dev server in the developer org on 2026-12-21 (119 GET requests, about 10 seconds); its forecast was compared with the real merge of three accounts: 88 of 89 kinds of record matched, and the difference (a duplicate below another duplicate counted as a child account) was fixed.
- Final run, 2026-12-21: a real merge of a third set of three ZZ_ accounts. The predicted staged share record refusal really happened first, and the merge was run after that record was removed. 90 kinds of record were compared and 89 matched in the comparison script. The one it flagged (Account.ParentId) was the script counting the duplicate that sat below another duplicate: the forecast of 1 child account moving was right. One kind (ContactPointOttSvc.ParentId) had no snapshot to compare.
- Validation rule marks (issue 343), 2026-12-25, developer org: two kept ZZ_ accounts (one filled in, one mostly empty) and 48 temporary rules limited to those two accounts by name. The page's own reader (dev server, GET only) read the formulas of all 49 active rules (one other rule was already there). A real merge was tried for each account with Apex; Salesforce refused both and listed every broken rule (22 for each account). All 67 marks of "Would refuse the merge" or "Passes" matched (41 on the filled account, 26 on the empty one). 29 were "Could not be worked out" (7 and 22). `ISBLANK` on number, currency, date, lookup, text, long text and `TEXT(picklist)` matched.
- Then the rules that did not pass for the filled account were removed. The page said it passes the 23 active rules (22 test rules and the other one) and the real merge went through. The live page was opened once at 1280 px: 23 rules shown, GET requests only. All test data was removed.
- Related contacts (issue 345), 2026-12-25, scratch org: the page's forecast (dev server, GET only) was compared with the real Apex merge for 7 sets of made-up ZZ_ accounts, covering every case in the table above. 7 of 7 matched: 6 refusals (cases 1, 2, 3, 4a, 4b and 6), and one merge that went through and moved one related contact and one direct contact, as the page said (case 5 and the direct row). The scratch org was deleted afterwards.

### Not done

- It works out only the simple validation rule formulas listed above; the others are "Could not be worked out".
- It does not look at what flows and triggers on Account do.
- It does not merge, and it cannot copy a value to the kept account.
- Records the person cannot see are not counted.

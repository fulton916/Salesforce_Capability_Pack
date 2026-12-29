<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Why can a user see this record?

## Why can a user see this record? (fourth tool)

A read-only page, `tools/record-access/record-access.html`, that explains how one user can see the record open
in the current Salesforce tab, and with two users why one sees it and the other doesn't. Links
`shared/pack.css` and `shared/user-picker.css`, and adds `record-access.css`. The popup button reads the active
tab's address with `recordIdFromUrl` (`shared/recordid.js`) and opens `record-access.html?host=<host>&record=<id>`; with no
record in the address the button stays enabled and the page opens with an empty record box (a box
takes a pasted link or Id, which is also how the dev server is used).

- `tools/record-access/record-access-logic.js` — pure, tested: `to18`, `explain(facts, userIds)`
  (routes per user as chains of plain steps, `mismatch`, `difference`, `verdict`, `notes`),
  `toPlainText`, `owdText`, `causeInfo`. Facts shape: schema `sf-record-access/1` (see the demo file).
- `tools/record-access/record-access-read.js` — `readRecordContext(api, id)` (record, owner, parent, org-wide
  default; throws plain `Error`s) and `readRecordAccess(api, ctx, users)` (everything else; each area fails
  softly into `notes` / `warnings`). SELECT, COUNT and describe only. The share table is found by describing it: only
  HTTP 404 ("no such object") means the object has no share table (`shareMeta`); any other failure is "could not be read,
  so it was not checked".
- `tools/record-access/record-access.js` — the page. Headings are "1. Choose the record" and "2. Choose who to look at". With a record open the record box sits behind "Use a different record"; pasting a link or Id, pressing Enter or "Use this record" loads it, and "Find out why" first loads a record still in the box (`recordToLoad` in the logic file: the Id to load, or null when the box is empty or names the record already shown). The user lists use `makeCombo` with `renderUser` (shared/combo.js), closed until clicked or typed in. `?host=`, `?dev=1`, `?demo=1`, plus `&record=`. Demo:
  `http://127.0.0.1:8780/tools/record-access/record-access.html?demo=1` (`samples/record_access_demo.json`, made up).
- The answer on screen belongs to the record and users on screen (record-access.js). `state.load` numbers the record
  loads: only the newest applies its record or its error (text that is not a link or Id is not a load). `state.run`
  numbers the runs: `dropAnswer()` (a newly loaded record, another or a removed user) takes the result away and drops a
  run under way, which then draws nothing, shows no error and leaves the busy state of a newer run alone. While a user box
  holds typed-over text (`combo.isDirty`) the result is hidden and "Find out why" is disabled with the reason; an emptied
  box removes its user at once. `restoreUsers` never replaces what the person picked, removed or is typing. With `a=` or `b=` in the address,
  "Find out why" stays disabled, with no reason text, until `openFromAddress` has put the users back (or could not).
- `tools/record-access/record-access-rules.js` — pure, tested: restriction and scoping rules. `parseCriteria(text, forUser)` (one or more
  `field op value` joined by AND, or all by OR; ops = != < <= > >=; value a quoted text, number, true/false/null or `$User.Field`; anything
  else, such as parentheses, IN, LIKE, mixed AND/OR, `Owner.Name` paths, is "too complex" and gives `ok: false` with a reason),
  `neededFields(rules)`, `checkRule(rule, userVals, recVals)` (outcome `hides` / `passes` / `notApplies` / `maybe` for restriction rules,
  `scopes` / `notApplies` / `maybe` for scoping rules; text compares ignore case, 15 and 18 character Ids are equal), `ruleSentences`.
- Restriction and scoping rules: `readRecordAccess` reads, with the record's facts (per-record cache key `rules:<object>`, so read again
  for a newly loaded record and by "Read it again"), Tooling API
  `SELECT Id, DeveloperName, MasterLabel, IsActive, TargetEntity, EnforcementType, UserCriteria, RecordFilter, Description FROM
  RestrictionRule WHERE TargetEntity = '<API name>' AND IsActive = true` (`api.query(soql, {tooling: true})`). Facts:
  `facts.rules = {read, error, items:[{id, devName, label, type: "Restrict"|"Scoping", userCriteria, recordFilter, description}],
  recordValues}` and `user.ruleValues` (one extra SELECT on User per user and one on the object for the record, only fields the rules use,
  validated against describe and limited to comparable types). A failed read is `read: false` with the cause, never "none". `explain`
  gives each user `rules = {state: none|found|failed|unread, header, lines}` and `ruleSfNote`; a user Salesforce says cannot see the record
  gets the hiding (or may-hide) restriction rules as the first causes instead of the old generic one (omitted when the rules were read and
  none can hide it); `difference.rules` lists a rule that hides or may hide the record for one user and not the other (and turns "same
  access" into a difference). Scoping rules are only ever worded as changing the default list views and searches, never as hiding.
  Confirmed live (a throwaway Developer Edition org, a test custom object, 2026-11-22): `EnforcementType` is `Restrict` or `Scoping`;
  `UserCriteria` and `RecordFilter` are stored exactly as typed in the metadata (for example `$User.Department = 'X'`, `Region__c = 'East'`,
  `OwnerId = $User.Id`); the Metadata API accepted only a single condition on each side in that org (AND, OR, !=, IN, parentheses, dates all
  failed on deploy), so the AND / OR / other-operator support is written for what Salesforce documents, not seen live. And
  `UserRecordAccess` did NOT reflect a restriction rule: for a user matching the rule's criteria, on a record outside its filter, it still
  said the user can read the record. The page therefore says "Salesforce's answer above may not include restriction rules (in a test it still said 'can view' ...)" (only when a
  rule hides it by its criteria), and the headline carries the same caveat in one sentence. Wording is always "by its criteria" / "should hide",
  never observed fact; when Salesforce already says no access the rule "would also hide" and is not a likely reason (`wouldAlso`); with two users
  the headline never says "same access" when the rules differ; a text-vs-number comparison (`<`, `>`) is `maybe`, not false. Not confirmed: that the rule really hid the record for that user (no way to run a query as that user from
  the CLI here).
- Tests: `tests/record_access_tests.mjs` (reasoning, mismatches, a faked org, rules, which sharing rule, the guard) and `tests/metadata_read_tests.mjs` (readMetadata, the XML reader, the repo-wide method guard).
- Rules that matter: **the verdict comes only from `UserRecordAccess`**; routes are explanation. When
  they do not agree, `mismatch` says so with likely causes, never as fact. Route levels are capped by
  the user's object permissions. A user with no Read on the object has no routes (`gate`), unless
  `object.permissionsApply === false` (Task, Event: no ObjectPermissions rows exist, the reader checks
  with a COUNT; nothing is capped and there is no object View All / Modify All route, but "View All Data" and
  "Modify All Data" are still a route) or Salesforce says the user can see the record (safety net, with a note). Group
  membership is worked out upward with a visited set (loops are safe) and a depth cap. The headline
  is `sfLevel` (what the user can do); `sfShareLevel` (HasAllAccess counts) is what sharing gives, and a
  gap is `limitText`. `objectCap` follows Salesforce: Modify All (or Modify All Data) is full, Edit + Delete is
  full, Edit alone is edit, Read (or View All) is view. Never describe a user with Read, Edit and Delete as
  limited. No UserRecordAccess row (inactive user) is `inactive`, not a mismatch.
- Manager routes: `readMemberRoles` (reader, exported for tests) walks DOWN from groups with
  `DoesIncludeBosses` that the record is shared with, and from an owner queue, through groups, role,
  role-and-subordinates and territory groups (visited set, MAX_DEPTH, MAX_MEMBER_GROUPS,
  MAX_MEMBER_USERS, `capped` flag). Facts: `memberRoles[groupId] = {roles: [{roleId, example, count}],
  users, capped}`. `explain` finds a member whose role is strictly below the user's (`membersBelow`).
- Access through the account (Cases, Opportunities and Contacts with an `AccountId`; `record-access-logic.js` `acctScope`,
  `shareRows(rows, scope)`; reader `readAccountAccess`): the record's own share rows and the parent
  account's share rows go through the same loop, so groups (nested), roles, role-and-subordinates,
  territories, bosses-groups and role-above are reused. Facts: `facts.account = {id, name, rows:[{who,
  level, cause}], truncated, owner:{id, name, roleId, level}}`, and `user.accountTeamRole`. The reader
  selects `UserOrGroupId, RowCause, CaseAccessLevel` (or `OpportunityAccessLevel`, `ContactAccessLevel`) from `AccountShare`
  for the account (one query, LIMIT 2000) and drops None and Owner rows. The owner's level is the Owner
  row's level, with `UserRole.CaseAccessForAccountOwner` / `OpportunityAccessForAccountOwner` / `ContactAccessForAccountOwner` as
  fallback. Routes have keys and topics prefixed `acct:` and `detail.acct`, so they take part in topic
  matching and `hasInFacts`. An account route starts "The case belongs to account 'X'" and says
  "...which gives <level> access to the account's cases". A None row gives no route. The object-permission
  cap applies as for other routes. Extra queries: 1 account name, 1 AccountShare, 1 owner, 1 role, plus 1
  AccountTeamMember per user. Territory routes on the account come only from AccountShare Territory rows.
  A contact whose org-wide default is Controlled by Parent gets no account routes (access follows the account, through the parent flow). An ImplicitChild or ImplicitParent account row is a route only when its level is Read or Edit.
- Confirmed live (sandbox, read-only queries): `AccountShare.CaseAccessLevel`, `OpportunityAccessLevel`,
  `ContactAccessLevel`; `UserRole.*AccessForAccountOwner`; the Owner row equals the role setting; Team,
  Manual, Rule, Territory and Territory2AssociationManual rows carry their own levels; ImplicitParent
  rows are None. `ImplicitParent` means access to this record (an account) through a child record of it, and `ImplicitChild` means access to a child (contact, case or opportunity) through its parent account (Salesforce's AccountShare object reference; live check 2026-12-29: a user who only owned a case on an account got an `ImplicitParent` row, Read). Consistent with the data but not proven: people above an account holder or the account
  owner in the role hierarchy get the same level. Seen live (developer org, 2026-12-14): a user whose role is above the account owner's role
  gets the case at the owner-case level ("Manager of User").
- Which sharing rule (issue #26): `shared/metadata-read.js` + `tools/record-access/record-access-sharing.js` (pure). A share row with RowCause `Rule` does not name the rule, so the object's rules are read and matched. **The one exception to GET-only:** `readMetadata(api, type, fullNames)` (shared; the case routing page uses it too, for `AssignmentRules` and `EscalationRules`) sends a SOAP `readMetadata` POST to `${base}/services/Soap/m/${apiVersion}` (`Content-Type: text/xml`, `SOAPAction: ""`, `redirect: "error"` because the body carries the session id). Fence: `METADATA_TYPES` allow-list (`SharingRules`, `AssignmentRules` and `EscalationRules`; add a type here AND in `dev/dev_server.py` `META_TYPES`, with a test), names `^[A-Za-z][A-Za-z0-9_]*$` max 10 per call and 80 characters, type and names checked BEFORE any request, the body built only by `metadataEnvelope` from a fixed template with every value XML-escaped, no other path, method or body. It is the only place a request method is set apart from the fixed saves in `shared/org-write.js`, which sit behind the "Allow changes to Salesforce" switch (a test scans every non-test source file for `method:`, a verb string, XMLHttpRequest and sendBeacon and requires the single hit inside `readMetadata`; `sfconn.js` must still contain no `method`). The session id stays in memory. Answers are parsed by a small tolerant XML reader in the same file (`parseXml`, no DOMParser, namespace prefixes dropped, entities decoded); a SOAP fault or other failure throws `MetadataReadError` with a short plain `reason` (the record access page words it "Sharing rules for X could not be read (<reason>)" and keeps the plain route wording). Dev mode: `SfApi` has `metaBase` (`${origin}/sfmeta`), and `readMetadata` then does a plain GET to the dev server's `/sfmeta/read?type=&names=` (and `/sf2meta/`), which holds the same allow-list and name pattern, builds the envelope itself with its token and POSTs it (a body, no `method=` literal, so the existing dev-server read-only test still holds). Demo: `facts.sharing` in `samples/record_access_demo.json`. Facts: `facts.sharing = {rules: {<Object>: {read, error, items}}, values: {<Object>: {Field: value}}, fromGroups: {<DeveloperName>: {name, members: [{id, isGroup}], capped}}}`, present only when the record or its account has a `Rule` share row; roles carry `apiName`, territories `apiName` (DeveloperName), groups `developerName`. The reader (`sharingU`) reads rules per object with `ofRecord("sharingRules:<Object>")` (with the record's facts, memory only; a failure is never kept), the record's values for criteria fields with one SELECT (`ofRecord`, only fields describe lists, types in `SHARING_FIELD_TYPES`), and the direct members of public groups an owner rule shares from (one `GroupMember` SELECT, `Group.Type = 'Regular'`). `withLimit` also wraps `fetch`, so the rules read takes one of the 6 places.
  Matching (`matchRuleRow` in the sharing file, `ruleMatch` in the logic file): a rule fits a row when its `sharedTo` has the same group TYPE and the same API name (group DeveloperName, role DeveloperName, territory DeveloperName; `allInternalUsers` by type) and its access level equals the row's (for an account row, the rule's `accountSettings` level for Case / Opportunity / Contact; never by Id). Each fitting rule gets a state: owner rule (`checkFromSide`: role = exact role, role and below = the owner's role chain, group = direct members, queue, all internal users; territory or other sides, a group inside a group or a capped list = maybe), criteria rule (`checkCriteria`: three-valued, with the boolean filter; a field not read, a date or text compared by size, an unknown operator or an unreadable filter = maybe), territory rules (maybe) and guest rules (checked like criteria rules, on a guest user's row only). Rules that say "no" are ruled out; one left = named, several = "one of these N rules", none = old wording plus "no sharing rule found that matches" and Setup > Sharing Settings. A rule whose `sharedTo` is of another kind (managers, portal users) is listed as "Not checked" when nothing fits. Account rows use the account's owner, the account's own values and the Account rules. The explain notes: `sharingNotes` (rules not read: the plain note; read: the "worked out, not read from the share row" sentence). Confirmed live (a sandbox, read-only, 2026-12-04, API 61.0 in a raw probe, 67.0 through the dev server and the reader): `readMetadata` type `SharingRules`, fullName = the object API name, returns `records` with `sharingCriteriaRules` (fullName, accessLevel, label, description, sharedTo with one child such as `group`, `role`, `roleAndSubordinatesInternal` or `territoryAndSubordinates` holding a DeveloperName, `criteriaItems` of field / operation / value, `booleanFilter` like `1 AND (2 OR 3)`, `includeRecordsOwnedByAll`, and on Account `accountSettings` with case / contact / opportunity levels); an object with no rules answers `<records><fullName>X</fullName></records>`; a name that does not exist answers `<records xsi:nil="true"/>`; a wrong name gives a nil record, not a fault. In that org every rule was a criteria rule with operation `equals`; **not seen live:** `sharingOwnerRules` (written from the documented shape: `sharedFrom` with the same children as `sharedTo`), `sharingTerritoryRules`, `sharingGuestRules`, the other operators, a SOAP fault for a user without the permission (the fault shape is the standard one; which permission is needed is not verified), and a live check of the `GroupMember` read for an owner rule's group (the query is valid, it returned rows). A live Find out why on an Account and an Opportunity named the matching criteria rule, and for an Account whose one fitting rule's criteria did not match the record said so (data was probably changed after the share was made). **Names in rules (follow-up to a live check that found two confident wrong answers):** a territory in a rule is written `<Territory2Model DeveloperName>.<Territory DeveloperName>`; `terrBare` takes the part after the last dot and the model prefix is compared only when the active model's DeveloperName is known (`modelApi`, read with the territory list as `Territory2Model.DeveloperName`), else the bare match is accepted. Criteria values are written the way Salesforce stores them in rules: a picklist by its LABEL, `RecordTypeId` by the record type NAME. So `facts.sharing.describes[<Object>] = {fields: {<lowercase api name>: {name, label, type, picklist: [{value, label}]}}, recordTypes: [{id, name, developerName}]}` (from `describe`, only the criteria fields) is read, and `evalTerm` maps through it: a picklist matches when the record's value or that value's label equals the rule value (per value for multi-select); a record type matches by name, developer name or Id. "No" is said only when certain (the rule value is another entry's label or value, or the type compares exactly: text, number, boolean, ISO date, Id); anything unmapped (no describe, a text no entry has, an ambiguous date, a size comparison of text) is "may match". Match lines show the field LABEL. A rule to the same group at another level is listed too ("shares with this group at X, not Y; Salesforce keeps the highest level on the share row"). The no-match headline is short ("(no matching rule found)") and the reason is its own line. `RULE_MAY_HAVE_CHANGED` (sharing file) is one extra line, once per route, right after the reason line (none fit) or the headline (several fit); only on those outcomes (the one fitting rule says "does not match" is the none-fit branch), never on a clean single match or a may-match, never in the headline. **Unfinished sharing recalculation (issue #98):** when the record or its account has a `Rule` share row and at least one object's rules were read, `sharingU` (read file) makes one more read, never kept in the read cache (the answer changes): `SELECT Action, Display, CreatedDate FROM SetupAuditTrail WHERE CreatedDate >= <24 h ago, ISO> AND Action IN ('recalcSharingRuleStart','recalcSharingRuleComplete','recalcSingleSharingRuleStart','recalcSingleSharingRuleComplete') ORDER BY CreatedDate DESC LIMIT 200`. It fails softly (raw error to warnings, `read: false`). Facts: `facts.sharing.recalc = {read, error, open: [{kind: "object"|"rule", what, started}]}`. `openRecalcs` (sharing file, pure) pairs the rows: key = all-rules or single-rule + the text after the first ": " in `Display`; a start is open when no completion with that key is dated the same second or later (start and complete can share a second, and newest-first order can list the completion first); completions with no start are ignored. `ruleWords` takes `recalc` and `now`: on the uncertain outcomes an open entry makes `recalcSentence` replace `RULE_MAY_HAVE_CHANGED` in the same place, e.g. "Salesforce started recalculating sharing rules for Account at 14:05 today and the Setup Audit Trail shows no finish yet, so its shares may still be catching up." (a single rule is named; several are listed, three at most, then "and N more"; time in local time: "14:05 today", "14:05 yesterday", "14:05 on 10 Dec"). Read with nothing open keeps `RULE_MAY_HAVE_CHANGED`; not read (or `recalc` missing) keeps it too and adds the note "The Setup Audit Trail could not be read, so the page did not check whether a sharing recalculation is still running." (only when an uncertain outcome was shown). Only open recalculations that concern the route count (issue #215, `recalcsForRoute` in the sharing file): a whole-object one counts when its object label (the text after the colon) equals the record's object label or API name, or on an account route "Account" (the org's own Account label is not read, so a renamed Account is not matched by its new name); a single-rule one counts when its name equals the label or API name of a rule the route looked at (fitting, ruled out, or at another level), or when its own text names the route's object ("Initiated <Object> Criteria|Owner|Territory Rule recalculation: <rule>", kept on the entry as `ruleObject`), so the recalculation of a deleted, renamed or moved rule, which is no longer read, is not missed (issue #217; "Account Plan" is not "Account"); case and spaces are ignored. A single-rule entry with no object in its text (the guest form "Initiated Guest User Sharing Rule recalculation: <rule>") and a name that is not a rule read is kept as `unsure`. A known-wording entry for another object or rule is dropped; if none is left the generic line stays. An entry the page cannot place (no colon, or not the English wording, `plain` false on the entry from `openRecalcs`) is kept, marked `unsure`, and the line says the page could not tell whether it concerns that object's sharing rules. Known limit: an object renamed after the entry was written, or a translated Display that happens to have the English shape, cannot be detected. Confirmed live (a sandbox, read-only, 2026-12-13): `SetupAuditTrail` (Section "Sharing Rules") has four relevant `Action` values, always in start/complete pairs: `recalcSharingRuleStart` "Initiated sharing rule recalculation: Account" / `recalcSharingRuleComplete` "Completed sharing rule recalculation: Account" (the text after ": " is the object LABEL, e.g. "Account Plan"), and `recalcSingleSharingRuleStart` "Initiated Case Criteria Rule recalculation: Smart Order Case Sharing" / `recalcSingleSharingRuleComplete` "Completed ..." (the text after ": " is the rule's name; also seen "Case Owner Rule" and "Guest User Sharing Rule"). Start and complete can carry the same second; in DESC order the complete can come before its start; durations seen: 0 to 27 seconds. `Action` can be filtered in the WHERE, `Section` cannot, and COUNT or aggregates are not supported on `SetupAuditTrail`. **Not seen live:** an unfinished start (no completion), the actions written when org-wide defaults change, and Display text in another language (the pairing does not depend on the words, only on the text after ": ").
- Still not covered: Experience Cloud sharing sets. Access through the account is only as complete as the account's first 2000 share rows.
- Routes may carry a `topic` (same way in reached differently: a territory through a share row or the
  territory list, one group share as member or as manager, the owner queue as member or as boss, a
  direct share of the same RowCause). The difference matches by topic and, before printing any
  "X is not ..." line, `hasInFacts` checks X's own facts. Never print a lack that X's facts disprove. A route
  whose grantee or member is the other user (a share to them, they own the record, they are in the group)
  counts as held by them; `viaOther` then says "X is above Y" (`difference.via`) instead of a missing line.
  Territory names that repeat are shown with their parent ("EM (under EMEA Region)"), never by name alone.
  A team route that only restates the owner is dropped. "Explain the parent record" passes `a=` and `b=`
  (user Ids) in the address; `readUserById` puts them back.
- Territory routes (in `shareRows`, so they work for the record's own rows and the account's rows): a share to a
  Territory (or TerritoryAndSubordinates) group is reached by (1) a user assigned to it (computeReach, as before), (2)
  a user assigned to a territory ABOVE it (`territoryAbove`; key `shareTerrAbove:`, `detail.above`), or (3) a user
  whose role is above the role of someone assigned to it (key `shareBossTerr:`, detail type `shareBossTerritory`;
  territory groups all have `DoesIncludeBosses` true; members come from `readMemberRoles`, which takes
  `targetInfo` so a territory group's members are the people assigned to its territory, to EVERY territory above it
  (they get the access by route 2, so their managers do too; an empty territory under a populated one still has
  managers), and, for "and below", to the territories under it. Each role entry carries `terrId` (where its example
  member is assigned) so the step can say "assigned to territory 'P', which is above 'G'"; without `terrId` the old
  wording is used). Two territory causes (for example `Territory` and `Territory2AssociationManual`) give separate
  routes worded by cause (`causeInfo`: "manual territory assignment" for the manual one); same cause and level is one route.
  All three share the topic `territory:<type>:<territory>`, so one user in the territory and one above it compare by
  level. (2) wins over (3) for the same row. The Account territory-list route (ObjectTerritory2Association) is now
  one route per record territory and is skipped for a territory a share route already covers (topic
  `territory:Territory:<id>`, or a T&S one at or above it). `reachesTerritoryGroup` feeds `hasInFacts`, and
  `missingFor` says "or one above it". Confirmed live (sandbox, read-only): a user in a territory above a territory
  the account is shared with, role not above any member, gets Edit on the opportunity, and an identical user not in
  the territory gets nothing; users with no territory whose role is above territory members are the "Manager of
  Territory Member" rows Salesforce lists (the five missing rows of one case were exactly the five territory rows on
  its account). Not proven: that "and below" groups also give access upward (assumed).
- Reads in this tool go through `withRetry(api)` (record-access-read.js, used by record-access.js only; sfconn.js is
  unchanged): GET failures that are a dropped connection or HTTP 500/502/503/504 or errorCode SERVER_UNAVAILABLE (only with a 5xx
  status or none) are retried twice (300 ms, 1 s; delays and sleep are injectable for tests). Any 4xx is never retried,
  whatever its errorCode; nor are query errors.
- How `readRecordAccess` reads (record-access-read.js): every area is a promise started at once, chained only where it needs
  another (group names need the share rows and account rows; manager-group members need group names, roles and territories;
  a user's group walk needs their role chain and territory chain). Both users run together. `withLimit(api, MAX_IN_FLIGHT = 6)`
  wraps `get` (one GET holds a place, never a whole chain, so no deadlock); an api already limited is not wrapped again. Each
  area collects its notes in its own `blank()` and they are merged in a fixed order (roles, territories, shares, account, names,
  members, permissions, then each user), so notes read the same whatever finished first. Per-user notes are worded with the
  picked name and renamed to Salesforce's name if it differs. The user's territory assignments are asked for while the territory
  list is still loading and used only when territories are on. Progress is "Reading… (n of m)", counted per area (8 + users).
- Page-session cache (`createReadCache()`, `clearRecordFacts(cache)`; the page holds one in `state.cache`): `org` (roles,
  territories) and `rec` (share rows, record territories, account rows/owner/owner role, group and share-user names, manager-group
  members, permission count, restriction/scoping rules, sharing rules and the values they are checked against; keyed by record Id and
  replaced by an empty store when the record changes, and by `useRecord`). Each run takes the store once and keeps to it, so a run
  still reading for the old record cannot fill the new record's store. A read that failed is
  never kept (also not one that makes territories "off": that failing call is made again each time). Cached values are cloned on
  the way out. Memory only: no chrome.storage, localStorage or files. Pass no cache and nothing is kept.
- Salesforce's label next to a route (`sfLabelFor(key)` in record-access-logic.js; `route.sfLabel`, `difference.items[].sfLabel`; page
  `sfLabelNode`, class `sf-label`; plain text "Route n (gives X; Salesforce: LABEL):"). Confirmed on the View Sharing Hierarchy page
  (a sandbox): "Manager of Territory Member" for `shareTerrAbove` and `shareBossTerr` (also `acct:` ones), "Manager of Group Member" for
  `shareBossGroup`, "Manager of Queue Member" for `ownerQueueBoss`, "Manager of User" for `acct:ownerRole` and for the account route
  shared with a specific user (`acct:shareBoss:` whose detail has `type "shareBoss"`, `whoId` and `acct`; `sfLabelFor(key, detail)`
  decides from the detail because both shareBoss variants share a key prefix). Not tagged: `shareBoss` to a role group, the record-level
  `shareBoss` to a user, the record-level `ownerRole`. Do not add a label that was not seen on that page. To add one: add it to
  `SF_LABEL_BY_KIND` or `SF_LABEL_BY_KEY` (or the detail test in `sfLabelFor`), plus a test.
- Kept-facts line: `readRecordAccess` adds `facts.kept = {at}` (ms time) only when some of the record's own facts came
  from the cache; `at` is when the first of them was read into the record's store, so nothing kept for the record is older than
  that time. The role and territory lists are kept across records and can be older. Otherwise no `kept`.
  The page (`#kept`, `renderKept`) shows "Not everything here was read just now. Who this record is shared with, and the sharing and
  restriction rules, may date from HH:MM, and the role and territory lists may be older. Read it again". It says "may date from" because sharing rules are read
  only for a `Rule` or `GuestRule` row and a failed read is tried again, so not every kind was necessarily kept. The button is
  `readAgain`: a new cache (roles and territories too), then `run({again: true})`, which also reads the record itself (owner,
  org-wide default, parent) and the field lists again, with the same users. A failed run takes away the shown result and says so
  next to the error.
- A difference item carries `limited` and `effective` like the person's card; `givesText(item)` words it ("Would give
  edit access, limited to view by object permissions"), for the page and the copied text.
- Tasks and events (WhatId and WhoId): the parent is WhatId and the person is WhoId (`whoId`, user
  `whoSf`). The parent route is only added when Salesforce says the user can see the record; otherwise
  `parentLine` says the parent condition is met but not enough, with the unseen person as the likely
  reason (seen in a sandbox: related account visible, related contact not, task not visible), or says
  it could not tell. Do not state "whoever can see the parent can see them" as a general rule.
- The two-user difference compares by what sharing gives first, lists every route the other user
  lacks (even when both have routes) and a `levelNote`.
- What could not be read (issue #364): `user.unread` lists the per-user reads that failed ("groups", "territories" = their assignments,
  "object", "childCounts") and `facts.unread` the org-wide lists ("roles", "territories"; territories that are off are not unread).
  Facts without these fields mean everything was read. `unreadFor` says which of them matter for a user (the role list only for a user with a
  role); `notReadFor` holds which "is not in" sentence depends on which reads (a group can contain a role or a territory, so
  membership depends on those too) and gives the "could not be read, so the page cannot say whether ..." sentence. Such a difference item has
  `unread: true`, no `change`, comes after the missing ones and has its own heading (copied text: "Could not be checked:"). The person
  carries `unreadText` (card, copied text, first cause of `noRouteFound` and `routesLower`). `hasInFacts` runs first, so a user known
  to be in is never "could not be checked". `UserTerritory2Association` is looked at only when the Territory2 list was read, so any
  failure there, INVALID_TYPE too, is a note and unread. To add a sentence of the "X is not / has no" kind, add its reads to `notReadFor`.
- Assignments that do not count (issue #364): `readObjectSets` leaves out a permission set assignment with `ExpirationDate` at or before `now`
  (option of `readRecordAccess`), `IsRevoked`, `IsActive` false, or `PermissionSet.Type` "Session". A profile's own set always counts.
  A row is a group's own set when `PermissionSet.PermissionSetGroupId` is set or its `Type` is "Group" (kind "group", named by the group's
  `MasterLabel`); any other row with `PermissionSetGroupId` is a component of a group and is skipped. A session-based group's own set has
  `Type` "Session", not "Group", so it is left out as "session" under the group's name. Seen live (developer org, 2026-12-29): that row has
  `IsActive` true and both `PermissionSetGroupId` fields set to the group, and UserRecordAccess gives no access from it.
  An org without the three assignment columns is asked again without them. The ones that would give something on the object are in
  `user.object.notCounted` (`{kind, name, why: "expired"|"revoked"|"inactive"|"session", expired, ...flags}`), worded by `notCountedText`;
  when one of them would give Read, the no-Read line says "that counts now" instead of "at all", and a View All or Modify All (object or
  Data) that the other user lacks only because of them is named in "Why the difference" (`onlyNotCounted`), never "has no";
  a set that also counts through another assignment is not listed. Seen live (developer org, 2026-12-29): a session-based set's assignment
  (View All on Account) has `PermissionSet.Type` "Session" and `IsActive` true and UserRecordAccess gives no access, so `IsActive` does not
  tell. An assignment whose `ExpirationDate` has passed gives no access (UserRecordAccess went from Read to None) and a normal query no
  longer returns the row; only "query all rows" does, with `IsActive` false. So the date and `IsActive` filter is a safety net, and the
  "expired on ..." line shows only if a query still returns such a row. Not seen live: an assignment with `IsRevoked` true (a deleted
  assignment is simply gone, also from "query all rows").
- "Shared with" (issue #364): `explain().sharedWith` = `{intro, states, groups: [{title, rows: [{who, type, access, accessText, why,
  inactive}]}], total}`, built by `sharedWith(ctx)` from the facts alone: no query, no notes. The first group is the record (owner,
  org-wide default, share rows by access then name; identical rows once, one row per cause, rows giving None left out), the second the
  account's rows and owner within `acctScope`. A rule row uses the rule matching of the routes (`rulesOfRow`, which has no side effect; `ruleMatch` adds
  `ctx.recalcUnread`): one certain rule "Sharing rule 'X'", one that may match "Probably sharing rule 'X'", several "One of N", none "which one is not known".
  `states` say what is missing from the list. Facts for it: `shares.state` ("read", "noTable", "unread"; `available` is unchanged),
  `account.unread` ("rows", "owner"), `shareUsers[].isActive` and `account.owner.isActive` (read with the
  owner; absent = not known, then nothing is said).
  The owner's access is "Not known" without an Owner row when the record is Controlled by Parent or has no object permissions. `SHARED_FIRST`
  (50) is the number of rows shown and copied first.
- An Id in a restriction or scoping rule's checked values is shown by name when the facts have it (`idNames`, passed as `opts.names` to
  `ruleSentences`). `UserCriteria` and `RecordFilter` are never changed.
- Capitals and quotes in sharing rule criteria (issue #364): `CRIT_OPTS` turns on `textCase` and `quotedValues` of `shared/criteria.js` (see its
  header; case routing and the territory check pass neither). Documented by Salesforce (Help, "Sharing Rule Types"): criteria on Text and Text
  Area fields are case-sensitive in criteria-based sharing rules. Seen live (developer org, 2026-12-29, criteria sharing rules on a Text field
  of Account, by the `AccountShare` rows with RowCause `Rule`): capitals count for equals, does not equal, contains, does not contain and
  starts with; `"ZZ Smith, John",ZZJones` shares the records "ZZ Smith, John" (no quotes in the record) and ZZJones, not "ZZ Smith", "John",
  "zz smith, john" or a record whose value holds the quotes; `"ZZQuoted"` shares ZZQuoted only; the Metadata API returns the value with its
  quotes, as typed. Text Area is documented and not seen live. The other text types are "may match".
- Not covered (also in the page's Notes and the README): Experience
  Cloud sharing sets, field-level access, which sharing rule when the rules could not be read (the share row does not name it), shares to
  manager groups, the custom-object "Grant Access Using Hierarchies" setting (assumed on), members
  beyond the walk caps. Seen live (developer org, 2026-12-14): RowCauses Owner, Rule, ImplicitParent, Territory2AssociationManual and GuestRule; owner rules
  shared from a role, a role and its subordinates (stored as `roleAndSubordinatesInternal`) or a public group, to a role or group;
  criteria rules with notEqual (picklist values stored by label), lessThan, greaterThan, startsWith, contains; boolean filters
  `1 AND 2`, `1 OR 2`, `1 AND (2 OR 3)` (they deploy in API 68); a criteria rule shared to a territory and the territories below it
  (`territoryAndSubordinates`, `Model.Territory`); the territory-above route; a user without Metadata API rights gets the documented
  note and "a sharing rule". Cannot exist: `includes` (Salesforce refuses any sharing rule on a multi-select picklist field, "not
  valid workflow field") and `sharingTerritoryRules` (owner rules from a territory; refused with Enterprise Territory Management).
  Guest user sharing rules (issue #228; seen live in a developer org, read-only): RowCause `GuestRule`, to a group of type `GuestUserGroup`
  whose `RelatedId` is the site's guest user and whose DeveloperName is the site's name. The rule is a `sharingGuestRules` entry:
  criteria only, no `sharedFrom`, no `accountSettings`, `sharedTo` = `<guestUser>` holding that site name. `causeInfo` knows `GuestRule`
  ("Shared by a guest user sharing rule"); the rules are read when the record or its account has a `Rule` OR `GuestRule` row, and guest
  rules' criteria fields are read too; `computeReach` puts a guest user in the GuestUserGroup whose `RelatedId` is that user; the group is
  worded "the guest user of site 'X'"; `matchRuleRow` matches a guest rule only on a GuestUserGroup row (site name and level) and checks its
  criteria like a criteria rule, so a guest rule is never "not checked" on a `Rule` row (the "Not checked" line stays for managers, portal
  users and the like). Not seen: a guest rule on a child of an account (cases via the account; the rule has no `accountSettings`).
  An unreadable rule field (no field access, or a type rules cannot be checked on; the describe does not list it either) is named:
  `sharing.unreadable[<Object>]` lists the wanted fields `usableFields` dropped, and the "may match" line says "You cannot read the field
  'X'" (label when known, else the API name). A blank number: `checkCriteria` option `blankNumberIsNo` (default off; only the record
  access sharing and guest rules turn it on; case routing never does) makes a blank int/double/currency/percent/long give "no" for
  lessThan and greaterThan (seen live: no share row from either rule for a blank score). lessOrEqual and greaterOrEqual on a blank, dates
  and text stay "may match" (not verified). Not verified live: share-table field names, how group components appear in
  `PermissionSetAssignment` (component sets of a group are skipped; the group's own aggregate set is used).

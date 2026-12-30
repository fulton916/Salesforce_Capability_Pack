# Salesforce Capability Pack: Chrome extension

(Formerly the `sf-psg-compare` folder. Saved group files still use the schema ids `sf-psg-snapshot/1`, `/2` and `/3`.)

A Chrome extension with tools that only read your org by default: **Compare profiles, permission sets or groups**, **User access summary and
comparison**, **What broke since yesterday?**, **Einstein Activity Capture (email and calendar)**, **Territory & role hierarchy**, **Why is this account in this territory, or not?**, **Why can a user see this record?**, **Record Finder**, **All fields of this record**, **Edit a related list**, **What happens if I change this account's owner?**, **What happens if I merge these accounts?**, **Where is it used?**, **Field list for Excel**, **Opportunity stage map**, **Forecast setup check**,
**Page details for a ticket**, **Why did this fail?**, **Where does a user get this permission?**, **Why can't this user see this field?**, **Who has this permission?**, **Why can't this user log in?**, **What breaks if this person leaves?**, **Will this email be delivered?** and
**Search the Setup Audit Trail**, **Why does this case have this owner?** and **Did everything reach production?**. The developer tools, **Run a query (SOQL)**, **Import or update records**, **What changed recently, with package.xml**, **Check a flow for common problems** and **Compare one flow, class or rule between two orgs**, are off until you turn on "Show developer tools in the menu" in Settings.

It works in any org you can log in to. It uses the Salesforce login you already have in the
browser, so there is nothing to set up in the org. It only reads, unless you turn on **Allow changes to Salesforce** in Settings (off by default, see below). Five tools use it: **All fields of this record** can change a value that is not on the page layout, **Edit a related list** can change values in one related list of a record, the developer tool **Import or update records** can correct many records, or create new ones, from a file, **Why can't this user log in?** can unfreeze or unlock the user it shows, and **Einstein Activity Capture (email and calendar)** can add the people on its Add list to one configuration (not tried in a real org yet).

## What each tool answers

Compare profiles, permission sets or groups:
- What is different between these two groups?
- Does group X have anything group Y doesn't?
- Is the sandbox version of a group the same as production?

User access summary and comparison:
- What can this user access, and how do they get it (directly or through a group)?
- How do two users' access differ?
- How does one person's access in a sandbox differ from the same person's access in production (or any two orgs)?
- Do two users differ in call center, or in a custom setting (such as a bypass flag) that could make Salesforce behave differently for them?
- Who is in each Einstein Activity Capture configuration (also past the 500 users Setup lists), who is not connected, and can I get those lists into Excel? (the Einstein Activity Capture tool; pick one configuration to see only its users)

Territory & role hierarchy:
- What does the whole territory or role tree look like, and what is under this one branch?
- Can I get a branch into Excel?

Why is this account in this territory, or not?:
- Why is this account in this territory: which rule matched, or was it added by hand?
- Why is it not in that one: which rule line failed, and what is the account's value there?

Why can a user see this record?:
- How can this user see the record I have open: owner, role hierarchy, which sharing rule (and which roles it shares from and to), a team, a
  territory, a manual share, the org-wide default, View All?
- Why can one user see it and another can't, and what would change that?

Record Finder:
- I know only part of a name, number or phone number. Which record is it, and can I open it, without writing a query?

All fields of this record:
- What is the value of a field that is not on the page layout of the record I have open, and can I copy it?
- What are the label, the API name and the type of every field, and which fields are empty?

Edit a related list:
- Can I change the same field on many child records of one record (the Contacts of an Account, say) in one table and save them together?
- What exactly will change, and has anyone else changed these records since I read them?

What happens if I change this account's owner?:
- If I change this account's owner, which contacts, opportunities, contracts, orders, activities, notes and attachments move with it, and which stay?
- Which teams and manual shares are deleted, and which option decides each one?

What happens if I merge these accounts?:
- If I merge these accounts and keep this one, which field values will I lose?
- Which related records move, are combined, are removed or are left behind, and will Salesforce refuse the merge?

Field list for Excel:
- Document Account and Case for a colleague: every field with its type, description, help text, whether it is required, its picklist values and when it last changed, in one Excel file.
- Which custom fields still have no description?

Opportunity stage map:
- What opportunity stages does this org have, with what probability and forecast category, and which sales processes and record types use each one?
- Which stages need a look: in no sales process, inactive but still on open opportunities, or with a probability and forecast category that do not fit?

Forecast setup check:
- Which roles and territories have no forecast manager, or an inactive one, and which people who have left are still allowed to forecast?
- Who has no quota for this month (or quarter), and where in Setup do I fix each gap?

Where is it used?:
- I am about to change how Account records work. Which flows run when one is created, updated or deleted, in what order, and which other flows change or read Account records?
- I am about to change a field. Which flows use it, what does each one do with it (set it, check it, or just use it), and can I get the list into Excel?
- Which flows contain this text, or this record ID?
- Before I change or delete a custom field, what else uses it: Apex, page layouts, validation rules, formulas, reports, and can I put the list in a ticket?

Page details for a ticket:
- Who am I, which org is this, and which page was I on, in a form I can paste into a support ticket?

Why did this fail?:
- What failed, where, and for which user, in a debug log a user's failing action left behind?
- Which validation rule, flow step or line of Apex was it?

Where does a user get this permission?:
- Does this user get Delete on Account (or View Setup, or Edit on a field), and from which profile, permission set or group?
- Which permission set inside a group gives it, and did a muting permission set take it away?

Why can't this user see this field?:
- A user says "I can't see this field on the record page": is it object access, field access, the record type, the page layout or the Lightning page that hides it, and which one comes first?

Why can't this user log in?:
- A user says "I can't log in": is the user inactive, frozen or locked out, was the last attempt refused for login hours, IP address, a wrong password, an unfinished verification or single sign-on, and what should I do?

What breaks if this person leaves?:
- Before I deactivate Pat, what will stop working (scheduled jobs, dashboards, integrations, approvals) and what needs a new owner (reports, queues, default owners, flows, open records)?

Will this email be delivered?:
- Which sender addresses will Salesforce not send from, because their domain is not verified, and which flows and email alerts use them?

Who has this permission?:
- Who can delete accounts, or has Modify All Data, and how did each of them get it (profile, permission set or group)?
- Which profiles, permission sets and groups give it, and to how many active users?

Search the Setup Audit Trail:
- Who changed this permission set, field or user in Setup, and when, over the last few days or weeks, without downloading the Setup Audit Trail file?

Why does this case have this owner?:
- Why did this case go to that queue or person: who changed the owner and when, what the active case assignment rule does with it today, which flows set the owner, and what Omni-Channel did?

Did everything reach production?:
- We went live yesterday: which flows, validation rules, scheduled jobs and custom fields from the sandbox did not arrive in production, or arrived switched off?
- Which new fields have no profile or permission set that can read them, and what do I do in Setup about each?

## Known limits

- On 2026-12-05 the real extension (version 0.12.0) was loaded in Playwright's Chromium and checked read-only against a
  sandbox, using the browser's own Salesforce sign-in. These tools opened from the real toolbar popup and showed real data:
  Compare profiles, permission sets or groups, User access summary and comparison, Territory & role hierarchy, Why can a user see this
  record?, Where is it used?, Page details for a ticket, Why did this fail?, Where does a user get this permission?, Search the
  Setup Audit Trail and Why does this case have this owner? A second independent pass agreed. The popup was opened by
  script (`chrome.action.openPopup()`), not with a mouse click.
  Not covered: your own Chrome profile and a real click on the toolbar icon; opening a debug log through the toolbar (the
  org had none); the same person across two orgs; tools added after 0.12.0. Other checks used a local test server (see
  "What has been tested").
- A group is only read correctly when its Status is **Updated**. If it is Outdated or Failed, the
  page says so; recalculate the group in Setup and compare again.
- User access summary and comparison does not cover field or object access, what a permission set contains,
  sharing and record access, login history, or any change to a user.

## Territory & role hierarchy

The third tool shows the whole **territory** tree (Enterprise Territory Management) or the whole **role**
tree, already open, so there is no clicking of plus signs as in Setup. It is read-only and looks and
works like the other pages (same stylesheet, org name with Sandbox or Production, "Show API names").

- **Territories / Roles** switch at the top, labelled "Look at". It opens on Territories, or on Roles when the org has no
  territories (the page says so in plain words and Roles still work).
- **Territory model:** the Active model opens first. A "Territory model" list appears only when the
  org has more than one model, with each model's state (Active, Planning, Archived).
- **The tree** opens two levels deep (the top level and its children), like Setup > Roles; a branch picked from Find opens the branch and two levels below it. It has guide lines so the level is easy to follow. Each node that
  has others below it has a button to fold it and says how many are below it. "Expand all" and
  "Collapse all" do the whole tree. "Show API names" shows the API name next to each name.
- **Find a territory / Find a role:** type part of a name or API name (words in any order; the box says "Type part of a name, for example Sales"). The matches
  list under the box with the path above each ("Global › EMEA › UK"), so two nodes with the same name
  can be told apart. Press Enter or click one: the page shows only that node and everything below it,
  with "Showing UK and everything below it" and the path above it (each step is a link that goes up to
  that level). "Show whole hierarchy" goes back.
- **Summary** such as "412 territories, 7 levels", plus short notes: records whose parent is not in the
  list (shown at the top level), parents that loop back on themselves (the loop is cut and one of them
  is shown at the top level, and every one in the loop is marked "Parent loop"), and how many portal and community roles are left out.
- **Download CSV** saves what is shown (the whole tree, or the chosen branch), including
  folded nodes. The tree is in the cells: columns "Level 1" to "Level N", one name per row in the
  column for its level, then "API name" and "Path" (the full path from the top of the whole hierarchy).
  The file name has Territories or Roles, the model, and the branch name.
- **Show users** (in the "Display:" group with "Show API names"): who is in each role or territory. Choose what to show for
  each person: Name, Username, Email or Salesforce ID ("Don't show" is the default, and then the page is
  as above). "Include inactive users" (off by default, shown only when users are shown) adds inactive
  users, marked "(inactive)". Each role or territory shows a count ("3 users", or "No users") and its
  users in muted text, sorted by what is shown; when there are more than 10, "Show all 25" opens the
  rest. Names in a list are separated by "; " (real text, so copying keeps them apart). The summary adds
  "5,812 active users" on Roles. On Territories it counts people and assignments separately, for example
  "2,971 active people in 6,207 territory assignments": a person in two territories is one person but
  appears in both rows, and the rows and the download count assignments. Users are read the first time this is turned on for
  a view and kept only while the page is open; changing the field or the inactive box does not read the
  org again. If the users cannot be read (for example your user may not see users) the page says so
  next to the tree and the tree still works. In a branch, only that branch's users are shown and counted.
  On Roles, people in portal or community roles are not read or shown; a note (whole tree only, not in a branch) gives how many (active ones, or all of them when "Include inactive users" is on). If that count cannot be read, the note is left out and the reason goes under Notes.
- The download, when users are shown, adds after "Path" a "Users" column (the count) and then "User 1",
  "User 2", ... in the same row as their role or territory, as many as the busiest row needs. Each cell
  holds what is chosen on the page, in the same order, with " (inactive)" when inactive users are
  included. **That file contains people's usernames or emails: handle it like the user list it is.** A role or territory with many users makes a wide file, one column per person (one role with about 1,650 users gives about 1,650 columns). This is on purpose: each person sits in their own cell, so Excel functions such as COUNTIF, XLOOKUP and filters work on them.
  With "Don't show" the file is exactly as before.

It reads (all `SELECT`, nothing else): `Territory2Model`, `Territory2` (one model), `UserRole` (roles
that are not portal roles, plus a `COUNT()` of the portal ones). Only when "Show users" is turned on it
also reads `User` (users in roles that are not portal roles, plus two `COUNT()`s of the portal ones; Roles view) or `UserTerritory2Association` with the user's
name, username, email and active flag (the model on screen; Territories view).
Active and inactive users are read together and filtered in the page. Your user needs API Enabled and
View Setup and Configuration, and to be allowed to see users for "Show users". Nothing is saved in the
browser. The only file is the CSV you download.

Try it: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/hierarchy/hierarchy.html?demo=1> (made-up territories, roles and users). Against an org through
the dev server: `?dev=1`. The toolbar menu opens it as `hierarchy.html?host=<org host>`.

Not checked against a live org yet: the reads were tested only against faked answers, and the page only
in the demo.

## Why is this account in this territory, or not?

Use it when someone asks why an account landed in a territory, or is missing from one. Open the account and press the tool, or paste the account's Id or its link. It only reads: it never changes anything.

- **Check a territory:** search for it and see its rules line by line (also the ones from territories above that count for it), with the account's value and **Yes**, **No** or **May match**, and a plain headline that says why the account is or is not in it. Only the lines that caused a rule's No are highlighted, including a line that must not match because of NOT.
- **Territories the account is in now**, each with its parent territories and how the account got there: by a rule (with the rule names) or added by hand (with who and when).
- **Rules and territories do not agree:** the territories where the rules clearly say yes and the account is not there, or it is there by a rule and the rules clearly say no. The page words the reasons as possibilities and, for an active or planning model, says what to do.
- **Copy for a ticket:** the account, the chosen territory's answer with its lines, and where the account is and how.
- **Limits.** It checks the account as it is now. It says **May match** when it cannot be sure, for example for rules with TODAY. Whether **Run Rules** in Setup uses rules that are switched off was not tested. It does not cover territories of opportunities or leads, or who can see the account because of a territory.
- **When something cannot be read** it is named on the page. If the territories of the model cannot be read, the page only says how many territories the account is in. If Territory Management (Sales Territories) is not turned on in the org, or your user cannot see it, the page says so.

Try it: `python dev/dev_server.py --no-org`, then open <http://127.0.0.1:8780/tools/territory-check/territory-check.html?demo=1>.

## Where is it used?

Finds the flows that use an object, a field, a piece of text or a record ID, and shows the step inside each flow. A field search also lists every place a field can be used (validation rules, page layouts, Apex, reports and so on) and says for each whether it was checked, found something, or was not checked and why. For a custom object it lists the other places that use it, from Salesforce's own dependency list.

- One search box, labelled "What do you want to find?". Under it a "Try: Account · Opportunity · Case" row offers an object with one click (only objects the org has; the row is hidden when it has none), and a closed "How this works" fold holds the longer explanation. Type an object (label or API name) and pick it: the page at once shows the **object view** (below). Open Activity and Activity History are offered too, although Salesforce cannot list their records; a layout or report that shows an activity column is then found as "may".
  Then type a field of that object and pick it to see which flows use that field. Suggestions show the label first and
  the API name second. To look for a piece of text or a record Id instead, type it and choose "Find this text in flows and Apex": it looks in
  the flows and in the code of every Apex class and trigger, and nowhere else.
  A record ID matches in its 15 and 18 character forms. In an empty box nothing is picked: use the arrow keys or the mouse first.
- Opened from the Salesforce Capability Pack button, the box starts filled in: on a field's page in Setup (Object Manager) the object and field (the
  field search runs), on a record page, an object's list view or an object's Setup page the object (the object view runs).
  Ids in a Setup address (01I objects, 00N fields) are turned into names with two small reads.
- By default it reads the active version of each active flow. "Also look in inactive flows and drafts" adds the latest
  version of every flow where that is not the active one (it applies to the object view too). Contents are read a few at a
  time, with "Reading flows: 37 of 212" shown, kept in memory for the page session, and reused for every search: a field
  search after the object view (or the reverse) reads nothing again.
- **Calls to Salesforce.** A first field search can use about 900 of the org's daily API calls, because it reads every list of page layouts, list views, reports and so on. The page keeps what it read until you close it, so the next search, on any field, reuses it and costs only a few calls. A line under the search box says how many calls the search used and how many the org has left today, and when the page first read from Salesforce. "Read again" empties what was kept and searches again, for changes made since. When the org has fewer than 2,000 calls left, a search that is not in memory yet waits for "Search anyway" or "Cancel". For a standard field, if a whole place could not be read, the places are not counted as in memory. If only an item in a place failed (one page layout, say), they are still counted as in memory, but their answers are not kept: the next search goes through the places again and tries that item again. If Salesforce says the org has used its calls for the last 24 hours, the page says so plainly and those places show as not checked.
- **When the flows cannot be read** (no access to flows, for example), the page says it cannot say whether a flow uses the object, field or text, and takes any earlier search's answer off the screen. The other places are still shown.

**Object view** ("I am about to change how Account records work"):
- **Before the record is saved**, **After the record is saved** and **Before the record is deleted**: the record-triggered
  flows of that object, in the order Salesforce documents: active flows with a trigger order of 1 to 1000 first (lowest
  first, each showing "Trigger order 10"), then the flows with no trigger order, then 1001 to 2000. Flows with the same
  trigger order run in alphabetical order of their API names. Salesforce runs the flows with no trigger order in the order
  they were activated; that date is not available to the page, so they sit in a marked block, listed by API name in plain
  character order (capitals before lowercase, as Setup's Flow Trigger Explorer sorts them) and not numbered, with a plain note that their real order is not known. Flows that are
  not active do not run: they come last in their group, unnumbered, marked "Not active (does not run)", and show when
  "Also look in inactive flows and drafts" is ticked. Each flow shows its label, when it runs
  (created, updated, created or updated, deleted), active or not, its entry conditions in words ("Account Status equals
  Closed"; a formula is "has a formula condition"; none is "No entry conditions") and any scheduled or run-asynchronously
  paths. **Process Builder processes** on the object have their own part between "before" and "after": they run after the
  record is saved, before the after-save flows, and Salesforce does not promise an order among them, so they are listed
  by name and not numbered.
- **Runs on a schedule over these records**: scheduled flows whose start element names the object.
- **Other flows that change these records** (create, update or delete steps) and **other flows that only read them** (Get
  Records), each with its steps. A flow that both reads and changes the records is listed once, under "change", with
  all its steps; "only read" holds flows that change nothing.
- The object is matched by API name, never by label (two objects can share a label). The trigger object comes from the
  flow list's `TriggerObjectOrEvent.QualifiedApiName`, or from the flow's own start element when the list does not say.
- What the flow list alone says (the triggered flows, their order, when they run) shows first; the entry conditions, the
  schedules and the other flows fill in as the contents are read. "Download CSV" is available once everything
  is read: one row per flow step, or one row for a flow with none.
- No created or activation date is read, so the object view makes no extra call. Give each flow a trigger order in Setup
  (Flow Trigger Explorer, Edit Order) when the order matters. The CSV has a "Trigger order" column (blank when none) and a
  "Run order" column ("Runs in this order", "No trigger order: order not known" or "Not active").

**Field view**:
- Results: a summary ("Used in 7 flows, 5 of them active"), then one entry per flow with its type in plain words, active or
  not, which version was read, an "Open in Flow Builder" link, and its steps: "Update Records 'Update Account': sets Status__c".
  **sets** is a value put into the field (create or update records, an assignment), **checks** is a filter, a decision
  condition or an entry condition, anything else is **uses** (formulas, text, screens, actions). The field is found through
  `$Record`, `$Record__Prior`, record variables (Process Builder's current and old too), what Get Records stored, loop
  items (also loops over a related list such as `$Record.Contacts`, typed from the object's describe) and relationship
  paths such as `$Record.Account.Owner.Email`. A lookup field is also used by a path that goes through it: `$Record.Owner.Name`
  uses OwnerId, `Partner__r.Status__c` uses Partner__c. Such a step says how it is written: "uses OwnerId (written as $Record.Owner.Name)".
- **Possible matches** lists steps where a field of that name appears but the flow does not say which object it belongs to
  (for example a record variable with no type, a relationship that can point at several objects, or a record that comes out
  of a screen component, an action or a subflow; a direct reference to the rows selected in a standard Data Table is the
  exception, because the table says its object, but a loop over those rows is still only possible), and steps that save a
  whole record from a variable ("saves a whole Account record, so it may set this field"). **Could not look inside**
  lists the flows whose contents Salesforce did not return, mainly flows from installed packages, so nothing is skipped
  silently; flows with a version Id have an "Open in Flow Builder" link. Raw error text is folded under "Technical details" and "Notes".
- "Download CSV": one row per flow step, with "How sure" saying Sure or Possible, and one row for each flow
  that could not be looked inside.
- **Where this page looked** (a panel after the flow results, for every field search, custom or standard, and for a text search, see the next item): one line per place a field can be used, in this order: Flows, Validation rules, Formula fields (also default values and roll-up filters), Lookup filters, Workflow rules and field updates, Page layouts, Lightning pages, Quick actions, Buttons and links, Apex classes and triggers, Visualforce pages and components, Lightning components (LWC and Aura), Email templates, Reports, List views, Assignment, escalation and sharing rules, Approval processes, Paths, Matching and duplicate rules, Field sets, Record type picklist values and Report types, plus "Other places Salesforce lists" when Salesforce's list returns a kind not named above (Tab, App, Restriction rule, an unknown type; never dropped). Each line says, in words, **Checked: N found** (with the names), **Checked: none found**, **Checked X of Y: N found; Z could not be read (reasons)**, or **Not checked: <reason>**. The reasons are: this page cannot look here yet; your user is not allowed to read this; the read failed (details folded under "Technical details"); there are too many to read; needs a kind of read the pack does not do yet; and, for one item, hidden code from an installed package; and "you pressed Stop" for a place or item not read because the person pressed **Stop** (shown next to the progress line while reports, list views and the other places are read). A place that read everything says how many: **Checked all 12: 2 found**. The top line counts: "Checked 14 of 22 places: found in 3. Not checked: 8 (see why below)". Only when every place was checked in full and none found the field does it say "Not used anywhere this page looks"; otherwise it says that is not the same as "not used". The Flows line counts what was read ("Checked 6 of 100: 0 found; 94 could not be read"; flows from installed packages cannot be read by anyone), and the headline above the flows does too ("No flow uses it in the 6 of 100 active flows that could be read. 94 could not be read, so this page cannot say whether they use it."). For a **custom** field, Salesforce's own dependency list (the data behind Setup's "Where is this used?" button, Tooling `MetadataComponentDependency`, up to 2,000 entries) fills in the places it is known to cover (flows, validation rules, formula fields, lookup filters, page layouts, Lightning pages, quick actions, buttons and links, Apex, Visualforce, email templates, reports; for reports a note says the list may not include every report); for a place it is not known to cover (Lightning components, workflow rules, list views, assignment, escalation and sharing rules), and for Apex and for buttons and links, where it misses uses (an Apex class that has the field's name only in quotes is not in it), this page also reads the place itself, the same way as for a standard field. So for a custom field 16 of the 22 places are checked. A thing found both ways is one line. A place only this page can read is never "none found" when that read failed. If the list read fails, those lines say "Not checked: the read failed"; if it returns 2,000 entries the lines say it may be incomplete. For a **standard** field the list has no rows, so the places this page reads itself (validation rules, formula fields, lookup filters, workflow rules and field updates, page layouts and compact layouts, Lightning pages, quick actions, buttons and links, Apex classes and triggers, Visualforce pages and components, Lightning components, email templates, reports, list views, and assignment, escalation and sharing rules) are checked, and the six places that need a new kind of read (issue #287) say so. A flow Salesforce names that the flow search did not find is listed under the Flows line. "Copy for a ticket" and "Download CSV" carry the same lines (the CSV adds them under the flow rows, through the formula guard). The download is off when nothing was found anywhere. An object search keeps the earlier panel below.
- **A text or record ID search** shows the same panel with two lines, Flows and Apex classes and triggers. For Apex it lists every class and trigger whose code has the text (any capitals, also inside a longer word; a record ID in both forms), with how many times, on which lines (the first few, and then how many lines in all) and one short piece of the code. A comment and text in quotes count too. Code hidden by an installed package is named under "Could not be read". The line above the flows covers both places, for example "Found in 5 Apex classes and triggers. No flow that could be read contains it (6 of 100 active flows were read).", and says what could not be read; while Apex is still being read it says so. The top line of the panel says that a text search looks only in flows and in Apex classes and triggers; neither says the text is not used. If the flows cannot be read, the Apex line still shows. "Copy for a ticket", "Download CSV" and **Stop** work here too.
- **Other places that use it** (an object search only): Salesforce's dependency list, the data behind
  Setup's "Where is this used?" button, read with one extra query (Tooling `MetadataComponentDependency`, up to 2,000 entries). Items are
  grouped by kind in plain words (Apex class, Apex trigger, Visualforce page, Page layout, Lightning page, Validation rule,
  Formula or other field, Quick action, Button or link, Email template, Report, Tab, App, ...; a kind the page does not know
  is still shown, with its name split into words), with a count each, and a field or validation rule says which object it is on. No Ids are shown.
  A flow is listed once, however many saved versions Salesforce lists (in a sandbox, 113 version rows were 12 flows); a flow with several versions
  says "(N versions)". Flows the flow search already listed (in any version) are left out, and every count, the copied text and the downloads count each flow once.
  A flow Salesforce names that the flow search did not find has its own heading
  ("Flows Salesforce lists that the flow search did not find"). A lookup filter says which object it is on. "Copy for a ticket" copies the flows and the other places as plain text (first "Flows that use it (N)", then, only if there are any, "Flows that may use it (M)", each flow once and a flow in the first list left out of the second, then "Other places"), and both
  downloads (field and object) add the other places under the flow rows.
  - Custom objects (`__c`), custom metadata types (`__mdt`), platform events (`__e`) and their custom fields are looked up (the same answers were seen for all three in a developer org).
  - A standard field or standard object (Industry, Account) gets one line saying Salesforce's list covers custom fields and objects only; the flow results still cover it. Any other kind of custom object (big object `__b`, external object `__x` and so on, not checked) gets its own line saying so; for a field on such an object the line names the object ("Bar__c is on Foo__x, another kind of object, ...").
  - If the flows cannot be read (for example no access to flows), the other places still show. For a field, the flows that Salesforce's list names are under Flows, headed "Flows Salesforce's list names", to open and check. For an object, the "Other places" panel then says nothing about flow results.
  - For an object the list is short (in a test only quick actions came back, not its layouts or Lightning pages), so the page says to pick a field. A record ID or text search has no such panel: it looks in flows and Apex only.
  - If the list cannot be read, one plain line says so and the flow results still show; the raw error is under Notes.
  - At 2,000 entries the page says the list may be incomplete. Salesforce's list may also leave things out (for example not every report), and the page says so; check before you change or delete anything.
- Not covered: anything else Salesforce's dependency list does not return; Apex-defined types; a text or record ID anywhere but in flows and Apex. For a standard field (for example Account.Industry), which Salesforce's list does not cover, this page reads the validation rules, formula fields, default value formulas, roll-up summary fields, lookup filters, workflow rules and workflow field updates, every page layout and compact layout, every Lightning page and every quick action itself and lists each one that uses the field (a field named in a formula's text or on a page as text is shown as "mentions it", a field named in a filter, a criteria, the date of a workflow time trigger, an update, on a layout, on a Lightning page as a Dynamic Forms field or in a visibility rule, or on a quick action's form or predefined values as "uses it"; a column of a related list on a layout, which Salesforce names with an old-style code such as OPPORTUNITY.STAGE_NAME, and a column or the sort of a Dynamic Related List on a Lightning page, as "may use it"; on such a list a combined column such as Contact Name or an address may also be one of its parts, such as FirstName); a rule, layout, page or action it could not read is counted ("Checked X of Y"; Salesforce will not return some layouts at all). It also searches the text of every Apex class and trigger, Visualforce page and component, Lightning component (LWC and Aura) and email template for the field's name and lists each one as "mentions it": this is a plain text search, so a comment, text in quotes, a variable with the same name or the same field name on another object also counts (each line says so, and each find says whether the code also names the object, for example "mentions Industry once; Account is not named in it"). In email templates only the full merge field counts ({!Lead.Status}, not {!Case.Status}); a recipient or related-record field is "may use it" when the template does not say which object it is. Code from installed (managed) packages is hidden by Salesforce: those items are listed by name as "hidden code from an installed package" and counted ("Checked 56 of 59"), never shown as "none found". It reads every custom button and link on every object, and home page links: a merge field in the URL or in the JavaScript counts, in the new style ({!Account.Industry}) and the old one ({!Account_Industry}); a value filled in on a new record (a "/lightning/o/Contact/new" address with "defaultFieldValues=Status__c=New") is "uses it" on that object; in JavaScript the field's name as a whole word is "mentions it". Other plain text of a URL is not looked at. In formulas, filters, rules, buttons and list views a lookup field also counts as used when a path goes through it (Account.Name on a Contact uses AccountId); in Apex and Lightning components a custom lookup also counts by its relationship name (Partner__r for Partner__c). It also reads every report the user can see (one by one, "Reading reports: 12 of 36"), plus other users' private reports when the user may list them (the line says so when it cannot), and lists each report that uses the field as a column, grouping, filter, date filter, bucket field, summary or cross filter ("uses it"), names it in a formula ("mentions it"), or shows a related record's name that may be the field ("may use it", for example "Related To"); reports the user may not open are named under "Could not be read". It reads every list view the same way, for its columns, filters and sort fields (also through a relationship, such as Account.Industry on a Contact list view); lists in Setup that have no object cannot be read and are named, and other users' private list views ("Only I can see this") cannot be seen at all, which the line says. **Stop** ends a long read: the line then says how many were read ("Checked 12 of 36"), never "none found". For a **custom** field this page reads the same way, beside Salesforce's list: Apex, workflow rules and field updates, Lightning components, list views, buttons and links, and assignment, escalation and sharing rules. The other places of a custom field rest on Salesforce's list alone.

Try it: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/flow-usage/flow-usage.html?demo=1> (made-up flows). Against an org through the dev server: `?dev=1`.
The toolbar menu opens it as `flow-usage.html?host=<org host>` plus `object=` and `field=` from the open Salesforce page.

Checked against a live sandbox (read-only, through the dev server): the flow list and contents reads and the matching on
real flows (about 260 readable flows, read in about a minute), and the object view's list of triggered flows for Account.
Not checked: your own Chrome with a real click on the Salesforce Capability Pack button (the toolbar path was checked in Playwright's Chromium against a sandbox on 2026-12-05), opening the CSV in Excel, the "Open in Flow Builder" links, Process Builder (the sandbox has none).

## Page details for a ticket

Use it when something goes wrong and you need to raise a ticket. On any Salesforce page, click the
extension icon, then **Page details for a ticket**. A page opens with plain labelled lines:

- **When**: your local time with time zone, and UTC.
- **Org**: org name, Org Id, production or sandbox (and the sandbox name when the address shows it),
  instance and My Domain host.
- **You**: name, username, profile, role, language, locale, time zone and user type.
- **Page**: record page, list view, Setup page, home or other; the object, and for a record page the
  record Id, name, record type, owner, and who last changed it and when. For a list view, its name.
  A Setup page is named as Salesforce's Setup shows it (for example "Company Information"): the name is read
  from the title on the browser tab (only that name, never the page contents), or from a built-in list when
  the tab cannot be read, or made from the address as a last resort. Object Manager pages read like the
  breadcrumb, for example "Object Manager > Fields & Relationships".
  The Setup page line uses the browser tab's title; when it cannot be read it uses a built-in list of common
  Setup pages; for a page missing from that list it makes a name from the address, for example "SomeNewThing"
  becomes "Some New Thing".
- **Browser and extension**: browser and extension version.

Type what happened in the box at the top (optional; it goes first in the text), then click **Copy for a ticket**
or **Download (.txt)** and paste or attach it in your ticket. If one part cannot be read (for example
you are not allowed to see the record), the rest still shows, that part says why, and the raw message
is under "Technical details" on the page only. A failure says why in plain words: Salesforce could not be
reached (check your connection, reload the Salesforce tab and try again), your session expired, your user
may not be allowed, or simply that it could not be read.

What it never includes: the session id, cookies, the page contents, or any address parameter other
than the list view name. Only the page's path is used, so tokens and login parameters in the address
are dropped. No field values are read beyond the record's name, type, owner and change dates.
Nothing is sent anywhere and nothing is saved; the note is not kept.

Your own note is left as you typed it, except that anything shaped like a login session id or token
(a `00D...!...` session id, `Bearer ...`, `sid=`, `access_token=` and similar) is removed, and a line
near the buttons says so. Text like "error code=5" is kept. Older addresses of the form
`/one/one.app#/...` hide which record you were on (the part after `#` is never used), so the Page area
says so and asks you to open the record again and use the button from there.

**Privacy note:** the page says it in one line: "Contains your org's details, never your session or cookies. Paste it only into your company's own ticket system." (The text holds your org's details: org name and Id, your username, record names.)

Try it: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/page-details/page-details.html?demo=1> (made-up details). The toolbar menu opens it as
`tools/page-details/page-details.html?host=<org host>&url=<cleaned address>`. Checked read-only against a sandbox (org, user, record pages, a list view, a Setup page and home). Checked from the toolbar in Playwright's Chromium against a sandbox on 2026-12-05. Not checked: your own Chrome with a real click on the toolbar button, and the real clipboard.

## Why did this fail?

Use it when a user hit an error and you want to know **what failed, where, and for which user**
without reading a debug log by hand. The page does not turn logging on (you do that in Setup, see
below); it reads logs Salesforce has already written.

1. In Setup, type **Debug Logs** in Quick Find. Under User Trace Flags choose **New**. The traced user must be
   the person who does the failing action: for **Traced Entity Type** choose User, and for **Traced Entity Name** pick that person. Set **Start Date** and
   **Expiration Date** to cover the action (a trace flag lasts up to 24 hours). **Debug Level** is a
   lookup: typing a name finds nothing, so use the search icon to pick an existing level, or **New Debug
   Level** (a small window) to make one. Set Apex Code, Database, Validation and
   Workflow each to Info or finer (flows are only recorded when Workflow is at Info or finer). Logs made by
   running Apex from the Developer Console or the command line use their own levels, so some areas may
   not be recorded.
2. Ask the user to repeat what failed.
3. Open **Why did this fail?** from the Salesforce Capability Pack button, press **Refresh the list**, and pick the log.

The list shows the newest 100 logs first. When exactly 100 come back, the page says "Showing the newest 100 logs. Older ones are not listed." Otherwise the columns are: when (a short local date; the time zone is named once in the column title, for example "When (your time, New York)"), the result (a long result is cut to its first line, with the full text on hover), whose log, what ran and the
size. You can tick **Hide logs that say Success** (a save stopped by a validation rule can still say Success), or choose one user in the **Whose log** drop-down. The "How to turn on a debug log" fold is closed unless the list is empty or cannot be read. Picking a log shows a
headline ("2 problems found in this log" or "No errors found in this log"), who and when, and one card per
finding with the message in plain words, how long after the log started it happened (the log's own clock stays in the folded lines), where it happened (for example "Apex trigger AccountTrigger,
line 3"), what was running at the time, and a folded **Log lines** block with the raw lines around it.
**Copy what failed** copies the same thing as plain text for a ticket.

What it picks out: unhandled Apex errors (with the stack trace turned into "Apex class X, method y, line
n"), saves that failed (a validation rule, a required field, a duplicate, a locked record, missing
access and so on, with the kind of record being saved), validation rules (which rule, on which
object, the message the user saw), flows that failed (the flow, the failing step; to find other
flows that use the same flow, open "Where is it used?" from the Salesforce Capability Pack button), Salesforce limits (too
many queries, CPU time), and errors that were raised but may have been handled by the code (listed
separately, never as the cause). The line under the headline says once when the log was cut off, or when a category was not
recorded at a level high enough; Notes say what to change in Setup (so "no flow errors" is never claimed when flows were not recorded). The green headline "No errors found in this log" appears only when the log is complete and everything above was recorded. If an area was not recorded (for example Workflow below Info) or the log was cut off, the headline is plain, not green: "No errors found in the parts of this log that were recorded", and the line under it says what was not recorded. A log with no levels line at all also gets the plain headline "No errors found in this log", and the line under it says the log does not say what it recorded.

If Salesforce turns a request away because the org has used up its daily API request limit (Why did this fail?, Search the Setup Audit Trail and Page details for a ticket), the page says: "Salesforce turned this request away because the org has used up its daily API request limit. This is not a missing permission. Try again later, or ask your Salesforce admin to check API usage."

A validation rule's error message is not in the log. When a log blames a rule and gives no message, the page looks the rule up once (one read-only query on `ValidationRule` for all the rules in the log) and shows the message "from its setup in the org (not from this log)", with where it shows (for example "Shown at: Top of Page"); this is in the Copy text too. If the lookup does not work (no access, the rule was deleted), the card says the log does not include the message and that it could not be looked up in the org either, and Notes hold Salesforce's text. The log still shows. The **Result** of a log is the log's own status: a save blocked by a rule still says Success, so when the status is Success and the log has a problem that was not handled, the Result says "Success (the log ran to the end; this does not mean the save worked: see the problem below)", on the page and in the Copy text. The list column stays as it is.

What it reads: `ApexLog` (one `SELECT` for the list, newest 100, and one `GET` of a log's body), and `ValidationRule` (one `SELECT` through the Tooling API, only for the rules a log blames that have no message in it). GET and
`SELECT` only. It never creates or changes a trace flag, a debug level or anything else.

Known limits: Salesforce keeps logs only for a limited time (system debug logs about 24 hours) and cuts
off very large logs (the part after the cut, which may hold the error, is missing). Seeing other
people's logs may need extra permission in the org. Flow and validation messages were checked on 5 real logs
in a developer org (2026-12-14), not against every org's logs. A validation rule that blocks a save shows its name and, from the org's setup, its message (the log has none); the lookup needs permission to read validation rules. Nothing is kept after you
close the page.

Try it: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/error-tracer/error-tracer.html?demo=1> (seven made-up logs: a trigger error, a
validation rule, a failed flow, a clean log, a cut-off one and two validation-rule blocks with no message in the log, one looked up from a made-up rule table and one that cannot be looked up). Checked on 5 real logs from a developer org (a failed flow and a validation rule that blocks a save); not checked: handled errors or partial coverage in a real org's log, very large logs.

## Run a query (SOQL)

A developer tool (turn on "Show developer tools in the menu" in Settings). For people who write SOQL: write a query with help, see the rows, and get them into Excel. It only reads.

1. Open **Run a query (SOQL)** from the Salesforce Capability Pack button. On a page that shows an object or a record, the box starts with a query for that object (`SELECT FIELDS(STANDARD) FROM <object> LIMIT 100`); otherwise it holds a simple example. The org's name is at the top and next to **Run**.
2. Under "Which data?" choose **Business data** (accounts, contacts, your own objects) or **Setup data** (Apex classes, custom fields, flows and other setup objects; read through the Tooling API).
3. Type the query. Object names are suggested after `FROM`; field names (with label and type) for the object in the query as you type, also through relationships (type `Owner.` for the owner's fields, `Contacts` inside `(SELECT ... FROM` for child lists). Up and down arrows choose, Enter or Tab accepts (when the highlighted name is already typed in full, Enter is a new line), Escape closes, Ctrl+Space opens the list. If the names cannot be read, the box still works.
4. Press **Run** (or Ctrl+Enter). **Stop** keeps the rows read so far.

**Checked before anything is sent.** The query must be one statement that starts with `SELECT`. `FOR VIEW`, `FOR REFERENCE`, `FOR UPDATE`, `UPDATE TRACKING` and `UPDATE VIEWSTAT` are refused, because they change "recently viewed" data or lock rows, and so is anything else that is not a plain read. The page says why in plain words and marks the place. Words inside quotes do not count (`WHERE Name = 'For View'` is fine), and line breaks, extra spaces and comments do not hide a clause. Comments and a final semicolon are blanked out of what is sent.

**The result.** A table with the columns in the order of the query. A related field (`Owner.Name`) is its own column; an aggregate shows its alias (or `expr0`, `expr1`); a child list shows its count and opens under the table, and says when Salesforce cut it off. Ids link to the record; empty values are blank; dates are as Salesforce sent them. Click a heading to sort (again for the other way, a third time for Salesforce's order). The filter box narrows the rows shown. Only the rows on screen are drawn, so a large result stays quick.

**Large results.** Rows are read in steps with progress. At 10,000 rows the read pauses and **Read more** carries on; the page holds at most 200,000 rows. The line above the table always says "Showing X of Y rows" when not everything was read, and why (paused, stopped, failed). `SELECT COUNT()` shows the number; `FIELDS(ALL)` and `FIELDS(STANDARD)` work (Salesforce needs `LIMIT 200` or less for `FIELDS(ALL)`).

**The API version.** The page asks the org for its newest API version before its first request (a query, the object list, a describe, Setup data alike) and says which one it used under the table ("Read with Salesforce API version 68.0."). This matters: through an older version Salesforce silently leaves out rows about objects that exist only in a newer one, and its own total is short by the same rows, so nothing looks wrong. If the list of versions cannot be read, the page uses version 67.0 and says so near the results: rows about newer features may be missing.

**When Salesforce sends fewer rows than it announced.** If a read ends with fewer rows than Salesforce announced (for example 22,354 of 22,424), the page says "22,354 rows read, but Salesforce says there are 22,424." with a warning under it: "Salesforce announced 22,424 rows but sent 22,354. 70 are missing, and the page cannot tell which. Try splitting the query into smaller parts." The warning stays next to Download CSV and Copy for Excel. It is not checked for COUNT(), aggregates, GROUP BY or OFFSET, where the numbers can differ; more rows than the total is no warning.

**An incomplete result looks incomplete everywhere.** After a pause, Stop, a failed Read more, the 200,000-row ceiling or a shortfall, the Download CSV button says "not all", the "Downloaded..." and "Copied..." messages say "Not complete: ...", the file name ends in `-not-all` (nothing is added inside the file), and the list of queries says "4,000 rows read, not all". A new query clears the filter, the sort, the copy-it-yourself box and those messages; so do a failed read and any change of the filter or sort.

**Errors.** Salesforce's message in plain words, with the row and column marked on a copy of the line, and its own text under "Technical details". For a wrong field or object name the page offers the closest real name and a button to use it.

**Download CSV** and **Copy for Excel** (tab separated) use the rows shown now, after the filter and sort, and every column. A child list becomes one cell with one line per child record, written `Field=value; Field=value`. A text value starting with `=`, `+`, `-` or `@` gets a `'` in front so Excel does not run it (the same rule as the other downloads).

**Queries you ran here** are listed to run again (shown after the first run), kept only while the page is open.

**What this page does not do:** it only reads. It cannot change, create or delete data, and it never stores anything. The footer says "Read-only: nothing in Salesforce is changed."

Try it without an org: <http://127.0.0.1:8780/tools/query/query.html?demo=1> (made-up accounts, 25,000 made-up contacts, a child list, an error and a refusal). The help for the demo is a closed "Things to try in this demo (9)" fold; the help for the keys is one line plus a closed "More about suggestions" fold.

## Import or update records

A developer tool (turn on "Show developer tools in the menu" in Settings). It corrects records that already exist, or creates new records, from rows you paste from Excel or from a CSV file, and tells you exactly what happened to each row. Step 1 asks first: **Update existing records** (usual) or **Create new records**; changing it with rows loaded asks first and clears them, like changing the kind of record. Each step on the page shows "Step n of 6". The numbered steps below are for updating; what is different when creating is in **Create new records** after them. Checking rows works whenever the page is connected; previewing and saving also need **Allow changes to Salesforce** in Settings (at the top the page says "Saving is turned off. Turn on "Allow changes to Salesforce" in Settings to preview and save. You can still load and check rows.", with an **Open Settings** link, when it is off). The footer says "Read-only unless you turn on changes in Settings." It never deletes, and it does not touch users, profiles, permissions, groups or sharing.

1. **Choose what to do.** In the "Object" box type the name or label of the kind of record (the list offers the objects this tool may change). Anything else is refused with the reason. The list is read when the page opens; if you press **Continue** (or Enter) before it has arrived, the page says "Reading the kinds of record in your org...", keeps what you typed and goes on by itself when the list is there (a later choice wins over an earlier one). If the list could not be read, the page says so and pressing the button again tries again; it never says there is no such kind of record because of that. The org's name and "Sandbox" or "Production" stay at the top of the page.
2. **Paste or choose a file.** Paste rows copied in Excel (a cell with a tab, a quote or a line break comes through whole), or choose a CSV file: comma, semicolon or tab is found by itself and shown; UTF-8 (with or without a byte order mark) is read as it is, and a file that is not UTF-8 is read as Windows-1252 and the page says so. The first row holds the column names. The first rows are shown. Nothing is uploaded or stored. At most 2,000 rows; more is refused with the count. A row that has fewer cells than the first row (Excel leaves out empty cells at the end of a row in a CSV) is counted and its row numbers are named: a cell that is not there never changes its field (the check notes it, or, if you chose to empty blank cells, lists the row as a problem, because "not there" is not the same as blank). A cell that starts with a `'` in front of `=`, `+`, `-` or `@` (how a downloaded file from this page protects a spreadsheet) has the `'` taken away, and the page says how many cells.
3. **Match the columns.** By API name or label, in any case. A label that two fields share is left for you. Every column has a picker with "Do not use" and "The record Id" (the Id column is required; 15 or 18 characters). Fields that cannot be changed are in the list but cannot be picked, with the reason. Two columns on one field is refused. Columns such as `Owner.Name` and `attributes` are left out with a note. **Blank cells** leave the field alone, or (your choice, with a warning) empty it. **Dates and numbers are never guessed:** if a date column is not yyyy-mm-dd the page asks once how it is written (month first, day first, or day.month.year) and shows examples from your own rows; the same for numbers (comma or dot as the decimal sign). A number that is unclear on its own also asks, for example `1.234` (a decimal or a thousands group?) or `1,234`; only plain digits with a dot (`1234.5`) are taken without a question. A thousands group must have three digits, the same sign all through, and may not follow a leading zero: `0.123` written with a comma as the decimal sign is refused as not certain, never read as 123. A time with a fraction of a second is refused rather than cut. A date and time without a zone is read in a time zone you can see and change (your browser's by default); an hour the clocks skip or repeat is refused. The preview shows a date and time in that same zone, with the zone's short name (for example `2026-09-12 16:30:00 GMT+2`), and the value as Salesforce stores it (UTC) next to it. Checkboxes take true/false, yes/no or 1/0 and nothing else. A picklist value must be an active value, or the label of exactly one active value (the page says it was translated); an unrestricted picklist is held to the same rule, so a typo is caught here. Record types and dependent picklists are not considered. Spaces and line breaks at the start and end of a cell are removed, as Salesforce does.
4. **Check.** Every row is looked at, with its row number from the file (the header is row 1): an Id that is wrong, damaged, of another object or repeated (15 and 18 characters are the same record), a record that is not found, a value that is refused or too long. A row that ends before the last column gets a note, not a problem (see step 2). Rows with problems are listed and can be downloaded. They stay out of the save only after you tick the box to leave them out; otherwise correct them and paste again.
5. **Preview and save.** Through the same preview and confirmation as "All fields of this record" (shared change panel). What is saved is exactly what was previewed: any change to the rows, the matching or a choice closes the preview and says so.
6. **Results.** Every row of the file ends with a result: saved, unchanged, refused (with Salesforce's own message), changed since the preview, unknown, not sent, left out. **Download CSV** (all rows with their result) or **Download CSV: rows not saved** (your columns exactly as they came, ready to correct). **Correct the rows that were not saved** takes them back into step 3. A cell that starts with `=`, `+`, `-` or `@` gets a `'` in front in a downloaded file, so a spreadsheet does not run it as a formula. When you load that file again, the page takes the `'` away by itself, says how many cells it did that to, and lists them among the values written differently. Below the preview a short list gives the row in your file, the record and its Id, because the preview shows names only. On a narrow screen the tables stack each row so nothing hides to the right.

**Set one value for every row.** In step 3, choose a field and type one value to give it on every record (or "Make empty"); add as many fields as you like and remove them again. The value is checked like a cell (dates as YYYY-MM-DD, numbers as digits with a dot), is shown in the check, the preview and the results file, and a field that also has a column is refused. **Long text** is saved with Windows line breaks (Salesforce stores them that way and counts each as two characters), so a text that differs only in its line breaks counts as unchanged. **Encrypted text** cannot be changed here (a query can show it masked, and writing that back would destroy it); **rich text** can, but it is saved as HTML and formatting that is not in the cell is lost.

**From the query tool.** After a query that reads one plain object and has an `Id` column, the result has a **Change these records** button. It opens this page in a new tab and hands over the rows shown, in memory (a message between the two pages of the extension, checked for origin, window and a one-time random key; nothing goes through storage or the address except that key). If they do not arrive the page says why. Rows that came from a query (or are taken back after a save) cannot be edited in a table, so they are also put into the paste box in step 2: change them there, or copy them to Excel and paste them back, then press "Read the pasted rows". While the box holds other text than the rows in use, the page says so and the preview cannot start. Only the Id column is matched at first, so a value read earlier is not written back over a newer one by accident; "Use all matched columns" turns the rest on.

**Create new records.** Choose "Create new records" in step 1. No Id column is needed (a new record gets its Id from Salesforce), and the choice about blank cells does not appear.

- **Fields.** Only the fields you may set on a new record (Salesforce's `createable`) can be matched; the others are listed with the reason. A field Salesforce requires (not allowed to be empty, no default on create, not a checkbox) with neither a column nor one value for every row is named before the check, and an empty cell in a required field is a problem row. Otherwise an empty cell means "not set": nothing is written, so Salesforce's own default applies (the page says so once). An empty or missing checkbox cell is left out, not set to false; a cell that says false, no or 0 is sent as false. Dates, numbers, time zones, picklists, lengths and long text follow the same rules as for updates.
- **Id columns.** A column that holds record Ids is never used. When rows hold the Id of a record of this kind, the page says these rows look like records that already exist and would be created a second time (and how many of those Ids are in your org right now); you must tick a yes before you can go on. Rows handed over from the query tool are for updating only.
- **Lookups.** A lookup cell (account, owner, record type) must be the Id of a kind of record the field may point to. Before anything is sent the page checks, by reading only, that those records exist, and names the row whose record is missing. Names of related records are not looked up.
- **Equal rows.** Rows that would create exactly the same record are listed with their row numbers and need a yes. Nothing is ever sent a second time by itself.
- **Preview.** Each new record with its fields and values in the shared panel, the number to type and (outside a sandbox) the org's name, the sentence about your org's automation, and who will own the new records (you, unless an owner column or value is used). Salesforce's assignment rules do not run. Duplicate rules are never bypassed: a refusal shows Salesforce's own message.
- **Results.** Every row of the file has one result with its row number; a created record shows its new Id as a link that opens it (when the page knows the org's address; the button "Download CSV: new Ids so far" saves the new Ids), and the download of all rows has a "New record Id" column, so a mistake can be undone by hand. The download of rows that were not created reads again here in "Create new records". If the answer from Salesforce is lost, the result is "Unknown": the record may or may not have been created, the page shows how to look (a query), nothing is sent again, and those rows are not in the download or in "Correct the rows that were not saved" unless you tick the box that says they may then be created twice.
- At most 2,000 rows, as for updates. Demo: the help is a closed "Things to try in this demo" fold grouped into Update and Create. `?demo=1&changes=1` has samples for creating (all fine, a required field missing, a lookup that does not exist, a validation rule, a duplicate rule, a lost answer, Ids of existing records, two equal rows).

**Leaving.** Closing the page (also while a save is running), or changing the kind of record, with rows loaded and not saved asks first; changing the kind of record clears the rows. After a save, closing the page and "Start over" ask as long as some rows were not saved and neither file was downloaded and they were not taken back ("Start over" then says those rows are lost); when every row was saved or already right, nothing asks.

Try it without an org: <http://127.0.0.1:8780/tools/import-records/import-records.html?demo=1&changes=1> (made-up org; the page lists samples with problems, refusals, a record that changes after the preview and 2,000 rows; add `&prod=1` to make the made-up org a production org, `&fast=1` for no wait on a save, `&slow=1500` to make every read slower, the list of kinds of record too, and `&slowsave=2500` to make the save slower, to try pressing a button before the list has arrived or changing something during a check, a preview or a save). Verified live only in a throwaway Developer Edition org through the dev server (`--allow-changes`).

## What changed recently, with package.xml

A developer tool (turn on "Show developer tools in the menu" in Settings), for the question "what changed since a date, and can I get it as a package.xml?". The Setup Audit Trail says who did what but cannot give a component list for a deployment. This page reads the components themselves and their changed date.

1. **Pick a period.** In the "Period" box choose last 24 hours, 7, 30 or 90 days, or "Choose dates" (a From date and "To (including this day)"). The days are your own days in your browser's time zone, which the page names; times in the list and the CSV are in that zone (the CSV also has UTC).
2. **Changed by (optional).** Search by name, username or email, or paste a user Id. Empty means everyone.
3. **Find what changed.** The page reads every kind of component it covers (the list is under "Kinds of component this page does not cover"), several at a time, with a Stop button. Each component shows its label, API name, the object it belongs to, who changed it last and when.
4. **Filter.** By "Kind", and by "Search" (label, API name, object or person, in any order). Components from installed packages are left out, with their count; one switch shows them.
5. **Tick.** One component, everything under one kind, or everything shown. The package.xml holds exactly the ticked components (also ones a filter now hides; the page says how many), for the org's newest API version. **Copy package.xml** and **Download package.xml** give the text; **Download CSV** gives a CSV for Excel; **Copy for a ticket** gives plain text for a ticket.

**Names.** A package.xml lists names, and a wrong name makes a retrieve fail or quietly skip it. The page builds names by rules that were compared with Salesforce's own list (`sf org list metadata`) in two orgs: a field is `Object.Field__c` with the object's API name (Salesforce's Tooling API sometimes gives an Id instead, which the page looks up), a validation rule, record type, workflow item or quick action on an object is `Object.Name`, a global quick action has no object in front, an email template, report or dashboard has its folder in front (`unfiled$public/` for the Unfiled Public folder), a flow is named without a version number (several changed versions are one component), a layout is `Object-Layout name`. Where no rule is safe (a profile, whose name is not always its label, so System Administrator is `Admin`; a layout name with brackets or an ampersand, which Salesforce writes in its own way; workflow field updates, tasks and outbound messages), the page asks Salesforce for the exact name of that one component. A row whose name cannot be built or read says why and cannot be ticked; the page never writes a guessed name. Permission sets that Salesforce makes itself (one for each profile, the combined set of each permission set group) are not components and are not listed. Components of installed packages can be shown but not ticked (this page does not offer them; the page says how many there are, and how many of them have no name). So are components Salesforce keeps but a retrieve did not give when this was tried against real orgs: deleted fields (renamed with _del), fields of an object the org's object list does not hold (apart from Task and Event fields, which are offered; custom fields of objects Salesforce gives this page no name for, such as Data Cloud objects, are listed apart: this page cannot look up their names, so it does not offer them, but most of them can still be retrieved, and `sf org list metadata --metadata-type CustomField --target-org <alias>` gives the names to add by hand), layouts that Salesforce itself says it cannot retrieve, layouts made by approval processes, field sets of objects that cannot be customized, and reports or email templates in a private folder. Reports, dashboards and email templates in a folder that is not shared with anyone, and reports in Unfiled Public, can be ticked but carry a note: a retrieve gives only what the person retrieving may see, so they may be left out of the result (in one test most of them came back, in another most did not). A folder inside a folder is written Parent/Folder/Name.

**What it cannot tell you (also on the page, in the closed fold "Limits of this list (6)").**
- Salesforce keeps only the last person who changed a component. Choosing a person therefore misses components that someone else changed after them.
- Components that were deleted do not appear.
- A changed date can move without a person editing: a deployment, a package update or a Salesforce release can touch it.
- Lightning pages have a changed date but no "changed by". With a person chosen they are in their own group, "Changed in this period, by whom is not known", not matched to anybody and not dropped.
- A kind that could not be read, or was read in part, is listed with the reason, and the page never says nothing changed while one is missing.

Try it without an org: <http://127.0.0.1:8780/tools/recent-changes/recent-changes.html?demo=1> (a made-up org with every name trap, a kind that cannot be read and one read in part).

## Check a flow for common problems

A developer tool (turn on "Show developer tools in the menu" in Settings), for people who build flows: find risky steps before users do. It reads the contents of one flow, or of every active flow, and runs five checks of its own. Read-only: GET only, nothing changed, nothing saved.

1. **Pick a flow.** Use "Search" (label or API name) and pick one (an active flow is read at its active version, a flow that is not active at its latest version); one status line ends "Selected: ...". Or press **Check all N active flows** (until a flow is picked, that is the main button). Progress is shown ("Read 12 of 100 flows") and **Stop** ends the run: the flows not read are named and counted.
2. **Read the findings.** Flows with the most problems come first. Each finding names the step (its kind, label and API name), says what is wrong, **why it matters** and **what to do**, in plain words. A kind of problem with many steps (for example 30 steps with no path for errors) is folded under one heading. Filter by kind of problem or by flow name. **Open in Flow Builder** is shown only when the page was opened from a Salesforce tab.
3. **Download.** **Download CSV** has one row per finding, one row for each flow read with no findings ("No problems found by these five checks"), one row for each flow that could not be checked (with the reason), and one for each flow not read because you pressed Stop. Every flow's API version is in the file.

**The five checks.**
- *Records read or changed inside a loop.* A Get, Create, Update or Delete Records step that runs once for each item of a loop. The page follows every connector of the flow (decisions, default paths, go-to connectors, error paths), so a step reached through a decision counts. A step counts as inside the loop only if it is on a path that comes back to the loop: a step after the loop ends does not, and neither does an error-logging step that ends the flow (it runs once). An error path that goes back to the loop is reported as running for each item that fails. Nested loops work; the finding names the loop (and the outer one).
- *Step with no path for errors.* A Get, Create, Update or Delete Records step, an Action or an Apex plug-in call with no path for errors. It is not checked for flows that run before a record is saved or deleted, or for Process Builder processes and orchestrations; the page says so for each such flow.
- *Record Id typed into the flow.* A typed value, formula, text template or screen text with something that looks like a record Id. An 18-character value counts only if its ending is right for the first 15 characters and a digit is among the first 3; a 15-character value only if it has a digit among the first 3, a "0" as the 6th character and a letter. The finding says "looks like" and shows the value and where it sits. Names, labels, references and merge fields are never read. A doubtful value is left out, so an unusual 15-character Id may be missed.
- *Old API version.* Flagged when the flow's API version is 9 or more versions behind the newest the org offers (about three years), and always when it is below 50.0. If the page cannot ask Salesforce for the newest version, it says so, flags only flows below 50.0, and never calls the others fine.
- *No description.* The flow version has no description.

**What it will not do.** A flow it cannot look inside (flows from installed packages return no contents; the list shows how many) is listed as "Could not be checked" with the reason and counted apart, never as having no problems. A check that could not be made for a flow is said under that flow. "No problems found" is only said for flows that were read, and always "by these five checks". It does not check whether a flow does what you want, other versions of a flow, typed values that are not Ids, or changes made by Apex or subflows a loop calls.

Try it without an org: <http://127.0.0.1:8780/tools/flow-check/flow-check.html?demo=1> (a made-up org with nested loops, typed Ids, a flow that runs before save, installed-package flows that cannot be read, and a flow whose read fails). The page has a closed fold "What is checked (5 checks)" and, in the demo, a closed "Things to try in this demo" fold.

## Compare one flow, class or rule between two orgs

A developer tool (turn on "Show developer tools in the menu" in Settings), for the question "is this the same in production?". Setup shows one org at a time; this page puts one Apex class, Apex trigger, flow or validation rule from two orgs side by side. Read-only: GET only, nothing changed, nothing saved.

1. **Pick the other org.** Open both orgs in this browser (each in its own tab, logged in) and pick the other one, as on "Did everything reach production?" (when exactly one other org is open, it is picked by itself). The same org on both sides is refused. Each org is named and the page says which is production; production goes on the right when the other org is known not to be production, and **Swap** turns them round.
2. **Choose what to compare.** Choose the "Kind" (Apex class, Apex trigger, flow, validation rule) and use "Search". The list holds the names from **both** orgs, so something that exists in only one of them can still be picked; each name says "In both orgs" or "Only in <org>". Things are matched by API name (a class or trigger by namespace and name, a flow by namespace and API name, a validation rule by object and rule name), never by Id: two rules with one name on different objects are two rules.
3. **Read the two versions.** The page says in one line how they differ ("12 lines differ in 3 places.", or "The two versions are the same."). Below, the left org and the right org are side by side with line numbers on both sides. A line only on the left is marked with a minus, a line only on the right with a plus, a changed line with a tilde, and the part of a changed line that differs is underlined, so colour is never the only sign. **Only the changes** (with a few lines around them) folds the unchanged parts (each fold can be opened); **Everything** shows every line, however long. **Ignore spacing** (extra spaces, tabs and blank lines) is a switch, and the page says when it is on (blank lines are then not shown). The text of a flow leaves out canvas positions (where a step sits on the screen) unless you tick **Include canvas positions**.
4. **Copy.** **Copy for a ticket** gives plain text for a ticket (unified-diff style, with the org names as headers and the settings that were on); **Download (.diff)** and **Download (.txt)** save the same text.

**What is compared.** Apex: the code (and, for a trigger, its object and events, and for both the API version and status, shown apart from the code). Flow: the active version in each org; a flow with no active version in an org is read at its latest version and the side says "Not active; showing version N". The page always says which version is shown. The flow is turned into text (keys in alphabetical order, one value per line, lists of steps sorted by name), so the same flow gives the same text in both orgs; a flow that differs only in canvas positions says "the same". Validation rule: active (yes or no), description, error message, error location and the error condition formula, as labelled lines.

**Missing and unreadable are not differences.** "Not in <org>" means the question was answered and nothing with that name is there. "Could not be read in <org>" means it was not answered (no permission, a session that ended, the contents not returned; the raw reason is in a folded Technical details). The code of an installed package is hidden by Salesforce, so it is "could not be read: Salesforce hides the code of managed packages". In both cases there is no comparison, no "the same", and the side that could be read is shown alone.

**What it does not do.** It does not compare other versions of a flow, other kinds of component, or anything a person has not picked. A name that exists only in an org whose list of names could not be read is not in the list (the page says which list failed).

Try it without an org: <http://127.0.0.1:8780/tools/compare-component/compare-component.html?demo=1> (made-up orgs: a class that differs, one that is the same, one only in the sandbox, one hidden by a package, one that cannot be read, flows that differ only by positions or really, a flow not active in production, and validation rules).

## Field list for Excel

Setup's Object Manager lists an object's fields (label, API name, type) but has no export, and a field's description, help text and picklist values are only on that field's own page. This page puts them all in one list, for one or more objects, and downloads it for Excel. Read-only; it needs no new permission.

1. **Choose the objects.** Type part of a name in "Find an object" and tick one or more objects. The common objects (Account, Contact, Lead, Opportunity, Case) are listed first, under a "Common" heading, then "All other objects". Enter ticks and reads an object only when the text leaves exactly one object, or exactly matches one label or API name; with several matches Enter does nothing. Opened from a Salesforce page of an object (a record, a list view or Setup's Object Manager), the page starts with that object chosen.
2. **Get the fields.** The page reads each object (a few at a time, with a Stop button). Every field of every chosen object is listed, however many there are; the page draws 100 rows at a time ("Show more") but the counts and the file always have all of them.
3. **Look, search and filter.** One search box looks in the label, API name, description, help text and picklist values. "Custom fields only", "Custom fields with no description" and "Required fields only" each say how many fields they would show; there is also a choice of type and, with several objects, of object. The line above the list says "Showing X of Y fields". "Custom fields with no description" is the list of fields still to document (Setup gives standard fields no description, so they are never in it).
4. **Download.** "Download all N fields (CSV for Excel)" and, when a filter narrows the list, "Download only the K fields shown (CSV for Excel)". "Copy ... for Excel" copies the fields shown as tab-separated text to paste into a sheet. One row per field: Object, Object API name, Field label, API name, Type (in words such as "Text (255)", "Picklist", "Lookup (Account)", "Formula (Number)"), Required, Description (only a real description; empty otherwise), Description note (why it is empty: "No description" for a custom field, "Standard field", "Part of Billing Address", "Not available from Salesforce" or "Could not be read"), Help text (only real help text), Help text note ("Not available from Salesforce" for a field only the definition list has), Picklist values, Depends on (controlling field), Last changed (only a date and time such as 2026-11-12 16:48 that Excel reads as a date; the heading names the time zone, for example "Last changed (America/New_York)"), Last changed by (only a name), Last changed note (why the date or name is empty: "Not recorded by Salesforce", "Could not be read", "Part of Billing Address", "Name not recorded by Salesforce"; a failed read is always named here), Custom field, Unique, External Id, Default value, Formula, Part of and Data sensitivity. The CSV has the byte order mark Excel needs for accents, and a value that starts with = + - or @ gets an apostrophe in front so Excel does not run it.

**Where each fact comes from.** The object's own description (describe) gives the list of fields, label, type, size, required setting, help text, default, formula and picklist values. Salesforce's field definition list (`FieldDefinition`, one query per object) gives the description, the last change (date and person) and the data sensitivity. Checked read-only in a developer org: it has a description and a change date for custom fields and none for standard fields; it has no entry for the parts of an address (BillingStreet and so on) or for many system fields (the User object has 192 described fields and 76 definitions); it has a few the description lacks (UserRecordAccessId), which the page lists as well and marks. It does not give a second batch, so the page asks for one object at a time.

**What the cells say when they cannot say the fact.**
- "No description" (in the Description note) is shown only for a custom field when Salesforce answered and the description is empty. That is all the "Custom fields with no description" filter counts. A standard field's note says "Standard field".
- On the page the Description note is not a column of its own: when a field has no description the Description cell shows the short note in quiet text ("Standard field", "No description", "Part of Billing Address"). In the file the two stay separate columns.
- "Could not be read" (in the Description note, in red in the Description cell on the page) means the read of that object's descriptions failed; those fields are not counted as having no description, and the box above the list says what failed (the raw text is folded under "Technical details"). The help text, type and required setting still show, because they come from the other read.
- "Not available from Salesforce" means the field has no entry in the definition list; "Part of Billing Address" marks a part of an address or location. Neither is counted as having no description.
- "Not recorded by Salesforce" is a field with an entry but no change date (all standard fields).
- An object that cannot be read at all is listed as failed with its reason, and the others still show.

**Required** means the field's own setting: it cannot be left empty when a record is saved, whichever way it comes in (page, import or API). The page layout and validation rules can make more fields required; the page does not look at them. A checkbox is never counted as required, and a field Salesforce fills in itself is not either (a created date, or the owner, which becomes the person creating the record). A custom field marked Required in Setup that also has a default value is counted and says "Yes (has a default)": it cannot be left empty, but a new record gets the default.

**Picklist values** are the values Salesforce's description lists, for all record types together; values that only some record types offer are not told apart. Salesforce leaves inactive values out (a value made inactive in the test org was not in the description), so inactive values are not shown. A value whose stored value differs from its label is written "Label (stored as value)", the default value "(default)". A dependent picklist says which field controls it, not which value goes with which controlling value.

**Excel's limit.** A cell in Excel holds at most 32,767 characters. A text longer than that (a picklist with hundreds of long values can be) is not cut: it continues in the next column, named "Picklist values (part 1 of 2)", "Picklist values (part 2 of 2)", and the page says so before you download. The file and the Excel text keep the whole text.

**How many records have a value.** To decide whether anyone uses a field, press **Count how many records have a value** (above the list, after the fields are read). It counts one object at a time; with several objects, pick which one first, and count the others in turn (each keeps its counts until you read the fields again; nothing is saved). Nothing is counted automatically, because counting asks Salesforce one question for the number of records, one for about every 50 ordinary fields, and one for each checkbox and multi-select picklist (and a few other fields), so a big object takes a while (on the User object of a developer org, 196 fields, about 120 questions, each answered in a fraction of a second). A Stop button ends it between questions.
- Each counted field shows "1,204 of 5,000 (24%)": the records where the field is not empty, of all the records of the object, and the percentage. It says "less than 1%" rather than "0%" when at least one record has a value, and "more than 99%" rather than "100%" unless every record has one. The number of records and the counts are of the records **you are allowed to see**: Salesforce leaves out the records that sharing hides from you, so it is not "all the records in the org", and another person may get a different number.
- **Checkboxes** are never empty, so they are counted by how many records have the box **checked**: "Checked on 12 of 5,000 (less than 1%)", and "Never checked (0 of 5,000)" when it is checked on no record (a real result, not a failure). Multi-select picklists, times and similar fields that Salesforce cannot count the usual way but can filter on are counted by "not empty", one question each. A checkbox that Salesforce will not filter on says so.
- "Fields with no values or never checked" (next to the other choices, available once an object is counted) shows only fields Salesforce counted at 0: no record has a value, or the checkbox is checked on no record. A field that was not counted, could not be counted or belongs to an object with no records is never in it, and the line under the choices says how many were left out. The number in the box equals the rows shown.
- **What cannot be counted**, and what the cell says instead (never 0): long text and rich text areas, a whole address or geolocation (its parts, such as Billing City, are counted in their own rows), file data and encrypted fields ("... cannot be counted by Salesforce"), and a field that is in Salesforce's field definition list but not in the object's description ("not in the object's description ... so this page cannot put it in a count question"). Which fields can be counted is read from Salesforce's own description of each field.
- **When Salesforce says no or takes too long:** the field shows "Could not be counted: ..." with a plain reason (the raw text is folded under "Technical details"). If one field in a batch is refused, the page asks again in smaller pieces, so the other fields are still counted and only the refused one says why. If the whole object is refused, has no access, or Salesforce takes too long (it can on an object with millions of records; this was not tried on a large object), the page stops after a few tries in a row. The fields asked in those last tries say "Could not be counted: ..."; the fields it never asked say "Not counted: Salesforce kept taking too long on this object, so the rest was not asked." (or the matching reason); none is shown as 0. If only the number of records could not be read, the counts are shown with no percent and the page says why. An object with no records says "No records". Fields not counted because you pressed Stop say "Not counted (stopped)". A field of an object you have not counted yet is empty, not 0.
- **In the file:** once at least one object in the file has been counted, the CSV and the copied text get five columns after "Last changed note": "Records with a value, or checked", "Of records (the ones you can see)", "Percent with a value, or checked" (a plain number such as 24.08; it never says 100 unless every record has a value, so 89,999 of 90,000 is 99.998889), "What was counted" ("Has a value" or "Checked") and "Count note" (the reason when there is no number: "Long text fields cannot be counted by Salesforce", "Could not be counted: ...", "Not counted: Salesforce kept taking too long on this object, so the rest was not asked.", "Not counted (stopped)", "No records", "Not counted yet" for an object you did not count). The reason never sits in a number column.

**Count each value of a picklist.** Under the field count there is "Count each value of a picklist". Choose one picklist or multi-select picklist field of the object and press **Count each value**. The table shows each value (its label), what is stored, how many records hold it and the percent of all the records you can see, sorted with the most used first. A multi-select also has a row for records whose values are all outside the known list, and a row "No value" (last) counts the records where the field is empty. Choosing another object or field clears the table. A value that is no longer active but still holds records is marked "inactive". "Download CSV of the values" gives the same table for Excel (Object, Field, Value label, Stored value, Status, Records, Of, Percent, Note). Counting never starts by itself, and Stop works at any time.
- **Multi-select picklists:** a record that holds "Email;Phone" is counted once under Email and once under Phone, so the percents can add up to more than 100%. A row "Records whose values are all outside the known list" counts the records whose values are none of the known ones (for example a value that was made inactive, or never in the list); a record with a known value and an unknown one appears only under the known value. **Find values outside the list** (a button under the table, never pressed for you; it says first how many records and requests it takes) reads the field on every record that has a value and gives each stored value outside the active ones its own row marked "inactive", also when it sits in a record with known values; a read that is stopped or gives up shows only "at least" counts from the first records.
- **Inactive values** of a custom field are read from Salesforce's field settings. If that read fails, or the field is one of Salesforce's own, the page says so, and a record that holds only an inactive value is counted under "Values outside the list".
- **When it cannot be counted:** a value Salesforce refused or took too long on says "Could not be counted" and is never 0; a field Salesforce does not let you group or filter on says so; an object with no records says "No records". If a picklist has 2,000 or more values with data, the page says the list may be incomplete.

Try it without an org: <http://127.0.0.1:8780/tools/field-list/field-list.html?demo=1> (made-up objects: a 130-value picklist, one whose values pass Excel's cell limit, a formula, a master-detail, an address with its parts, an object with 522 fields, an object whose descriptions cannot be read and one that cannot be read at all; for the counts, Account has every fill from all to none, checkboxes checked on a few records and on none, a multi-select picklist, a long text field, Case has a field Salesforce refuses, Invoice has no records and Event Log times out; each question takes a moment so you can try Stop). The demo opens with a closed "Things to try in this demo (6)" fold.

## Where does a user get this permission?

Use it when you need to know **where one user gets one permission**: which profile, permission set or permission
set group gives it, which permission set inside a group, and what muting took away. It is the question behind
Setup's "User Access Summary" and its "Access Granted By" action, answered on one page and copyable for a ticket.

1. Open **Where does a user get this permission?** from the Salesforce Capability Pack button and pick the user (type part of a name or username; inactive users are tagged).
2. Choose the kind: **A system permission** (search by name, for example Modify All Data or View Setup), **Access to an object** (search the object, then a level: Read, Create, Edit, Delete, View All or Modify All) or **Access to a field** (the object, then the field, then Read or Edit). Lists show up to 100 matches; keep typing to narrow them. Names that start with what you typed come first, then names with a word that starts with it, and other names that only contain the letters come last (typing "rating" lists Rating before Operating Hours). Search finds both the label and the API name. The small API name under a label leaves out the leading "Permissions" of system permissions ("ExportReport") and the object part of a field ("Rating"). Every list works with the keyboard (arrow keys, Enter, Escape). If you type in a box without choosing from its list, the answer on the page is hidden and **Find where it comes from** waits; leave the box (click away or press Escape) and your chosen text comes back with the same answer, with no new read. Empty a box and leave it to clear that choice.
3. Press **Find where it comes from**.

The answer starts with one sentence ("Yes. Casey Sample gets Delete on Account from 2 places.", "No. ... does not get ...: not given anywhere.", "No. ... the group "X" would give it, but its muting permission set removes it."). It never says "No" when something it needed could not be read: it says "Not sure", names what could not be checked and, when it knows it, what it does know (for example: "What we do know: the group "X" would give it, but its muting permission set removes it."). A field that is given but whose object access could not be checked is a "Yes" that says so. Then, as cards (a label first, the API name small):

- **Gives it**: the profile, a permission set assigned directly, or a permission set group (naming each permission set inside it that gives it). A permission set that is both direct and in a group shows both. An assignment that ends on a date shows the date and time in your own time zone (with its abbreviation, also in the copied text). A source that is listed outright and also covered by View All Data (or another permission that includes it) says so: 'It is also covered by "View All Data", which it includes.' A source that gives it outright and by implication is one card with the reason.
- **Also covers it**: counted as giving it, because another permission covers this one: View All Data covers object Read and View All, Modify All Data covers Create, Edit, Delete and Modify All too, and View All Fields (on the object, or Global) covers field Read. Modify All Data and View All Data do not override field permissions, and nothing covers field Edit.
- **Removed by muting**: the group, the permission sets inside it that give it, and the muting permission set that takes it away. Not counted.
- **In a group but not passed on**: a permission set inside a group has it, nothing muted it, but the group's combined permissions do not have it (the page says a likely reason is that muting removes something it depends on). If the group is still being recalculated (status not Updated) the page says it is not sure instead.
- **Needs session activation**: session-based permission sets or groups that contain it. Not counted as giving it.
- **Not active**: assignments that were revoked or are not active and contain it. Not counted. Expired assignments are not shown: Salesforce stops returning an assignment within seconds of its expiry, so an assignment that has ended cannot be listed here (every answer that is not Yes says so). Only in the moment just before Salesforce hides it can an expired one appear. If a person has the same set or group assigned twice, the better one counts (an active one beats one that has ended).
- **Could not be checked**: what could not be read (a group's parts, a group still being recalculated, a directly assigned permission set you are not allowed to see).
- For a field, **Access to the object**: Read (or Edit, for Edit on the field) on the object is needed for field access to work, and the page says whether the user has it and from where. A field the user is "given" without that object access says it does not work. Some objects (for example Task and Event) have fields that field permissions control but are not set by object permissions at all: for those the page says access to the object is not checked here, and does not say the field does not work.
- An inactive user is said to be inactive: they cannot log in, so nothing applies now.
- **Open in Setup**: each profile, permission set and permission set group a card names has a small link on a line of its own under its title, and each permission set inside a group is listed once ("Given inside the group by:", "Taken away by:") with its own link, to fix it there. A muting permission set has no Setup page of its own in these links: its link says **Open the group in Setup** and opens the page of the group it belongs to. The links need the page to be opened from the Salesforce Capability Pack button on a Salesforce tab (the address comes from it); in the demo, or when an Id is missing, the same names show without a link. The links are not in the copied text. Checked live on 2026-11-23 by opening the pages in one developer org: a profile, a permission set, a permission set group, a permission set inside a group and a session-based permission set. Not checked in other orgs or editions.

After an answer, changing the **Level** redraws it from what was already read, with no new read. Changing the user or the permission clears the answer. **Copy the answer** puts the org name, the user's name and username, the permission (label and API name), the answer, every section, the notes and the date and time with its time zone on the clipboard as plain text (if the browser blocks copying, a box with the text appears to select and copy).

If you type a field that is not in the list, the list says that fields not listed (required fields, Name, system fields) are not controlled by field permissions and everyone with access to the object sees them. A field listed twice by Salesforce under the same label (Account.Parent and Account.ParentId) is one field and appears once.

With "Access to an object", objects that Salesforce gives no object permissions (for example Event, Task and Opportunity Product) are listed too, tagged "No object permissions". Choosing one explains what controls it instead of looking it up. For Event and Task the page offers buttons for the system permissions that control them (for example Access Activities and Edit Events); pressing one switches to "A system permission" with it chosen and keeps the user, and you press Find.

What it reads (GET and `SELECT` only; nothing is written and nothing is kept after you close the page): the org's API versions (it asks for the newest one for this page only), `describe` of `PermissionSet`, `ObjectPermissions` and `FieldPermissions` (for the lists; the first read of the field list is about 1 MB in a large org), then `User`, `PermissionSetAssignment`, `PermissionSet`, `PermissionSetGroup`, `PermissionSetGroupComponent`, `MutingPermissionSet`, `ObjectPermissions` and `FieldPermissions` for the one user and permission. A group's combined permission set (which has muting applied) is the truth for what the group gives. Only the user and the assignments are required: if something else cannot be read the page says so in plain words and the raw Salesforce text is under "Technical details".

Not checked in this version: permission set licenses, sharing, and access to Apex classes and Visualforce pages. The user's license can also limit what a permission does. On an API version without expiry or revoked details for assignments, an assignment that has ended may still be counted (a note says so). A session-based set or group is always listed under "Needs session activation": Salesforce does not tell this page whether it was activated. When the page could not check a detail of the org (for example because Salesforce would not describe an object), it answers "Not sure" (or a "Yes" that says what could not be checked), never a "No": a "No" is only given when everything needed was read. A "Yes" that rests on one group that is still being recalculated says it may change.

Try it: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/who-grants/who-grants.html?demo=1>. The demo has a made-up org with three users (one inactive) and a list of things to try at the top of the page. Checked read-only in a developer org through the dev server: the lists (system permissions, objects, fields), a profile, a directly assigned set, a group with a muting permission set, a session-based set, an expiry date and access from View All Fields. Checked again after a fix for asking about Modify All Data, View All Data or View All Fields (Global), for a test user and an administrator in a developer org: system permissions, object levels and fields all matched a separate query. Not checked in a real org: a group that is not Updated, an expired or revoked assignment, an inactive user, and View All Data or Modify All Data covering an object. Checked by a tester on 2026-11-24 in real Chromium 141 with a made-up org: the real toolbar popup (opened with `chrome.action.openPopup`, not a physical click), the cookie session lookup, all 8 menu entries, the answer pages, the real Windows clipboard, the Setup link opening, Settings on and off, that nothing is stored, and the 401 and no-cookie messages. Checked from the toolbar in Playwright's Chromium against a sandbox on 2026-12-05. Still not checked: your own Chrome with a real click on the toolbar button. If the page cannot connect (no session cookie, expired session, org not reachable), it hides the two steps and shows only what to do (log in to the org in this browser, then reload this page); a raw error text is only ever shown under the folded Technical details.

## Why can't this user see this field?

Use it when someone says "I can't see this field" and you need to know **which one thing hides it**. Pick a user, an object, a record type (or none) and a field. The page then checks, in this order:

1. **Object access**: can the user read records of the object at all?
2. **Field access**: can the user read the field? This is field-level security, worked out after the profile, permission sets, permission set groups and muting.
3. **Record type**: can the user use the record type? This matters for new records; existing records of that type still use its layout.
4. **Page layout**: is the field on the page layout assigned to the user's profile for that record type?
5. **Lightning record page**: does the page use the page layout or place its fields itself (Dynamic Forms), is the field on it, and is there a visibility rule on it?

The headline names the first thing that hides the field. Every check is then listed with one of these results: **Shows it**, **Hides it**, **Not sure** (could not be read, with the reason), **Depends** (a visibility rule that depends on the record's values) or **Does not apply**.

Limits, stated plainly:
- Salesforce does not let the tool read the org-wide default Lightning record page. When the user's app has no assignment for that object, the page says "Not sure", unless every record page of that object uses the page layout.
- The user's app is the one they used last. They may use others, where the answer can differ. This and the "large screens only" limit are also written under the Lightning page check itself.
- Record types that come from permission sets may show "Not sure".
- Where the access comes from (which profile, permission set or group) is answered by **Where does a user get this permission?**.

The object and field boxes find a match in the label or in the API name (so a field whose label is in another language can be found by typing its API name); label matches are listed first.

It only reads; nothing in Salesforce is changed. Try it without an org: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/field-visibility/field-visibility.html?demo=1>.

## Why can't this user log in?

Use it when a user says "I can't log in". It reads the user's record, lock state, Login History, Verification History and
profile, and gives one headline with the reason in plain words, most decisive first: the user is inactive; frozen; locked
out by wrong passwords; right now is outside the profile's login hours; or the last failed sign-in and why (outside login
hours, IP address not allowed, wrong password, verification not finished, single sign-on problem, or Salesforce's own
text when we do not know it). A part that could not be read and could explain the problem (the lock state, Login History, the profile, or login hours that cannot be judged, for example because the org's time zone is missing) is named in the headline, even when a reason was found ("so there may be another reason"). A refused sign-in that the present state contradicts is said so ("The lock has ended since"). If the user is a system user (for example Automated Process, which has no sign-in record) it says so: nobody signs in as it. Then what to do, with a link to the user's (or profile's) Setup page. Looking a user up only reads (`SELECT` and GET only) and
saves nothing. The one thing this page can send is the change behind the two buttons in step 8 (Unfreeze this user, Unlock this user): it
is possible only while **Allow changes to Salesforce** is on in Settings (off by default), only after you press the button, read the preview and
type the confirmation, and then it is one save of one field on the one user shown.

1. Open **Why can't this user log in?** and pick the user (type part of a name or username; inactive users are tagged and found too), then press **Find out why**.
2. Read the headline and "What to do". "Also found" lists any other reason (for example an integration whose wrong passwords may lock the user). A program's refusal ("Failed: API security token required", "Failed: SOAP Login Disabled") is only ever listed there: it is not a problem for a person's browser sign-in. Every sign-in is sorted by its type and subtype into the person (at the login page, single sign-on, Lightning Login, passwordless, a person approving an app in a browser, or any type we do not know, which is shown with Salesforce's own words so a failure is never hidden), a program (API and integration types, and apps signing in on their own: JWT, client credentials, refresh token and similar) or the background (Salesforce's own sign-in or a one-time login link; not proof that the person could type their login). Only the person's sign-ins can be the main reason, the last failure or the last success. A program's or the background's failed sign-in is never blamed on the person: when the rows read hold only those, the answer says no sign-in by the person was found (and how many rows were read, and how many are by a program and how many are background), so it cannot say why they cannot log in, and says to ask the person what they see; if the program is the problem, fix the password or token saved in that program (do not change the user's password, it would break the program). When the person's newest attempt was not at the login page or single sign-on, the answer says through what (for example the connected app's name).
3. **A failed attempt more than 7 days old is not presented as today's problem.** The answer says how long ago it was ("5 weeks ago", with the date), that Login History shows no sign-in attempt by the person since (some failed single sign-on attempts never reach it), and that it may not be the reason now; the first step is to ask them to try now and press "Find out why" again, said once. (Inactive, frozen, locked and outside login hours are checked as of now and are unaffected; when one of them is true now, an old failure is just listed with its date and is not called "maybe not the reason".) **A successful sign-in after the last failure changes the story**, and the page says so. When nothing explains it, the page says what it checked and what it cannot see: some failed single sign-on attempts never reach Login History, so "no failed sign-ins" is never proof.
4. **Recent sign-ins** (newest first, up to 50): the time with its time zone, the result in plain words with Salesforce's own text under it, how they signed in (a program's sign-ins are tagged "Program", Salesforce's own and one-time-link sign-ins "Background"; the person's have no tag), where from, and the app or browser. Tick "Show failed sign-ins only" to filter.
5. **What this user must do at sign-in**: a user counts as privileged with the System Administrator profile, or the permission Modify All Data, View All Data, Customize Application or Author Apex, and the page names which profile, permission set or group gives it. Privileged users who sign in directly are asked to create a passkey and get no other choice, unless the org has an extension from Salesforce (we cannot see whether it does). With single sign-on, the identity provider must send an accepted signal, otherwise they are asked too (Salesforce help article 005388907). A profile cloned from System Administrator cannot be recognised by name, only by its permissions. No dates are stated. When the user counts as privileged and nothing else explains the problem, the main answer adds one hedged sentence that points here ("That may be what they are stuck on"); it is not added after a recovered sign-in, when another reason is found or when the rule does not apply or could not be checked.
6. **Login hours and IP ranges** come from the profile and are shown only when set. Login hours are minutes after midnight in the org's time zone (Salesforce returns them as text such as "480"). A day whose start and end are equal (for example 0 and 0) is **closed**: sign-in is refused. A day with both empty has **no limit**, even when other days are set. 0 to 1440 is all day. Only a half-set or unreadable day is reported as unclear, never guessed.
7. **Copy for a ticket** copies plain text: the user's name and username and the reason. No IP address is copied unless the reason is the IP address.
8. **Unfreeze this user / Unlock this user** (issue #137). Only while "Allow changes to Salesforce" is on in Settings (otherwise one quiet line says so), only for a state the page really read as true, and only when your Salesforce permissions allow it (the field's settings are read; otherwise the page says why not and points to Setup). Pressing the button shows a preview with the user's name, username and whether the user is active (read again from the record, not from the page), then you type 1 (and, outside a sandbox, the org's name) and save. It changes one thing only: Frozen or Password locked from true to false, for the one user shown. It never freezes or locks, never touches passwords or activation, never changes any other field. Afterwards the page reads the user again and shows the new state and the new answer. Unfreezing does not make an inactive user active and does not reset a password; unlocking does not change the password, and a wrong password can lock the user again; other reasons the page found still apply. If Salesforce said the change was saved but the user cannot be read again, the page says so and that the answer above is out of date; if Salesforce's answer to the save did not arrive, it says it cannot tell whether the change was made and sends nothing again. The save is one request to the Salesforce API that updates the one login record of that user (Frozen or Password locked set to false, nothing else), sent only when you press Save after typing the confirmation, and only if the switch is still on at that moment. If you turn the switch off while a preview is being made, the preview is dropped and the focus moves to the line that replaces it. A different user, the switch turned off, or a late answer never acts on the wrong user; leaving during a save warns.

What looking a user up reads (`SELECT` and GET only; the save of step 8 is not part of it): `User`, `UserLogin`, `LoginHistory` (newest 50), `VerificationHistory` (newest 20), `PermissionSetAssignment` with the four permissions of each set, `Organization` (time zone) and, through the Tooling API, one `Profile` row at a time for `Metadata` (login hours and IP ranges). Each part is read on its own: one that cannot be read (no permission, object missing) is said on the page.

Not read: the org's own trusted IP ranges and lockout settings, whether the user has a passkey or other verification method (`TwoFactorInfo` is not available), and failed single sign-on attempts that never reach Login History. Checked with real sign-ins in a developer org: the login hours values above, the status texts "Success", "Invalid Password", "Restricted Time", "Restricted IP", "Failed: Computer activation required", "Failed: API security token required" and "Failed: SOAP Login Disabled", and that after 10 wrong passwords the user's lock state is set while Login History only says "Invalid Password" (the page's lock headline then wins). Other status texts are matched loosely. Not verified in a real org: the "Open in Setup" links. Not verified in a real org either: that this page works in an org that enforces passkeys or API Access Control (not tested), and the status text "Failed: Passkey required", which is made up (what Salesforce writes when a passkey stops a sign-in has not been seen; any status that names a passkey is shown as "Passkey needed" with its own advice, not as an unfinished verification code).

Try it: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/login-check/login-check.html?demo=1>. The demo has twenty-three made-up users (frozen and locked-out ones to try the Unfreeze and Unlock buttons with `&changes=1` on the address; inactive, frozen, locked, wrong password, outside login hours, IP not allowed, verification not finished, single sign-on, fixed since a failure, nothing found, privileged, unreadable, a system user, a program that was refused, a failure five weeks ago, only programs signing in, a background sign-in newer than a person's failure) and a list of things to try (a closed "Things to try in this demo" fold). The footer says "Read-only unless you turn on changes in Settings."

## What breaks if this person leaves?

Use it before you deactivate someone. Pick the user (active or inactive) and press **Find what depends on them**. It reads the org (nothing is changed, nothing is saved) and gives two lists. Each line says what it is, why it matters and where to change it (a Setup path in words, with an "Open in Setup" link where the address is certain).

- **Will stop working:** scheduled jobs they own (finished jobs are not listed), dashboards that run as them, connected apps with a saved sign-in of theirs and programs that signed in as them in the last 30 days (they stop when the person is deactivated), approval requests waiting on them, email services that run as them, single sign-on providers that register new users as them, and case escalation entries that notify them.
- **Needs a new owner:** active people who report to them or named them as delegated approver, queues where they are the only direct member (a public group or role in a queue is not looked at), sites that give them guest records, the default case owner and automated case user, email-to-case routing owners, their open cases, unconverted leads, open opportunities, accounts, contacts, open tasks and upcoming events (counts), active flows that name them by Id or username, and active case and lead assignment rules and case escalation reassignments that go to them (one line per rule, naming its entries: `entries 1, 2 and 4`).

The headline counts both lists, with a connected app that also signed in as a program counted once. A list that has findings and a check that could not be finished says so under its last line ("there may be more"). Scheduled job types are named only where Salesforce documents the code; any other kind reads "a kind of scheduled job Salesforce does not name; code X". With nothing found it says **Nothing found in what was checked.** and still lists what was checked and what was not: this is never an all-clear. If a part could not be read (for example you lack access to it) it says **Could not be checked: <reason>** and the answer is **Not a full answer**; so it is if you press **Stop** while the flows are read, if flows from installed packages cannot be looked into, or if a person's program sign-ins come in more than 2,000 different kinds (Salesforce answers at most 2,000 groups of the summary; every sign-in is counted otherwise). If Salesforce will not give the app names, the page says so and tells programs apart by how they signed in. **What this did not check** is always shown: scheduled report emails and report subscriptions, dashboard subscriptions, the default workflow user and the default lead owner (Salesforce does not let the page read them), other settings, records of other objects (only the objects named above are counted), Apex, custom metadata and formulas, approval processes that name them, private folders, flows that name them only by email, and inactive rules. Salesforce's own deactivation check stops on some of these (for example the default owner of guest records), one at a time; this page lists them together.

**Copy for a ticket** copies the person, both lists, what was checked and what was not. **Download CSV** has one row per finding (group, kind, what, details, why it matters, where to change it) and note rows for what was not checked; a file from an incomplete answer has `-not-complete` in its name.

What it reads (GET and `SELECT` only, plus the fixed read of case and lead assignment rules and case escalation rules that "Why does this case have this owner?" also uses): `User`, `CronTrigger`, `Dashboard`, `OauthToken`, `LoginHistory`, `ProcessInstanceWorkitem`, `EmailServicesAddress`, `AuthProvider`, `GroupMember`, `Site`, the Tooling `CaseSettings`, `COUNT()` of owned records, the active flows and their contents. It needs access to these (View Setup and Configuration, and Manage Users for Login History, is normal); a part you cannot read is named, not hidden.

Try it: `python dev/dev_server.py --no-org`, then open <http://127.0.0.1:8780/tools/leaver-check/leaver-check.html?demo=1>. Pat Example has one of every kind, Sam Sample has nothing found, Alex Demo has reads that failed.

## Will this email be delivered?

Salesforce no longer sends email from a sender address whose domain is not verified (Salesforce Help article 005316090, "Spring '26 Email-Sending Domain Verification Requirement"). A blocked email gives no error on screen; Setup > Email Logs shows "550 5.7.1 Delivery not authorized, message discarded". This page lists every sending domain of the org (org-wide addresses, active users' addresses, email alerts, flows), marks each one, and names the flows and email alerts that use the ones that are not verified. **It checks the setup. It does not know whether an email was delivered.**

1. Open **Will this email be delivered?** (the first screen is one panel with a closed "How this works" fold) and press **Check the senders**. It reads everything at once (about 50 seconds for an org with 436 active flows); **Stop** ends it early and the answer then says it is not complete.
2. Read the headline and "What to do". Each domain is marked **Verified** (an active DKIM key, or a verified Authorized Email Domain; one is enough, and it says which), **Not verified**, **Does not need it (public provider)** (gmail.com, hotmail.com and outlook.com; yahoo.com and icloud.com are not exempt) or **Could not tell**. The list is worst first, with the org-wide addresses, the number of active users, the flows and the email alerts of each domain, and what to do in Setup. "Needs attention" is the default; choose "All sending domains" to see the rest.
3. **Look up one address**: type or paste an address (or only a domain) to get the answer for it.
4. **Sender decided when it runs**: flows whose sender is the person who runs them, the Automated Process user, the Default Workflow User, or a variable or record field are listed as such. A flow with no sender set sends as whoever runs it. They are never counted as fine and never guessed. **Could not be looked into** lists flows (for example from installed packages) and email alerts that could not be read.
5. The deliverability setting "Use a substitute email address for unverified domains" is shown when Salesforce lets this page read it. On API version 68.0 it is not among the readable email settings, so the page says so and where to look in Setup, and the outcome reads "blocked, or sent from a substitute address if that setting is on". The daily email limits (single, mass, workflow) are shown.
6. **Copy for a ticket** and **Download all as CSV** (all domains, then the senders decided when they run, then what could not be looked into or read; the file name says `-not-complete` when something was not checked).

Rules it follows: a domain is **never** called "not verified" while the DKIM key list or the Authorized Email Domain list could not be read ("Could not tell", and the page says what is missing). A DKIM key covers the patterns in its `DomainMatchPattern` (a comma list; a wildcard `*.example.com` covers subdomains but not `example.com` itself; checked by creating keys in a developer org). A key that is not active, or active but not in status Active, does not verify. A subdomain of a verified domain is plainly "Not verified": Salesforce's release note "Verify Your Email Domain Ownership" says each domain and subdomain needs its own verification, and an active DKIM key's domain must match the whole domain of the From address. A subdomain covered only by a wildcard key (`*.example.com`) is "Could not tell": Salesforce does not say whether that counts (a bare domain covered only by a `*.` pattern is "Not verified"). A domain covered only by a DKIM key of platform type "Unified Messaging" is "Could not tell" too: Salesforce describes those as Marketing Cloud Next's keys and nothing confirms they verify email sent from Salesforce itself; the page says why and what to check in Setup > DKIM Keys. If the org does not show the DKIM key columns that say which subdomains a key covers (or its platform type), what depends on them is "Could not tell" and the page says so. The bold headline never reads as an all-clear: whatever was not checked, was decided when the flow runs, or could not be read is named in the same sentence, and the same sentence heads the ticket copy and the CSV. A verified domain with an org-wide address that is not verified is shown as such in its label, not as a plain "Verified". The search box also finds flows and email alerts in the "decided when it runs" and "could not be looked into" lists. Flow variables are never resolved (a flow can change them while it runs); constants, plain text templates and formulas that are only a quoted text are.

What it does not cover: emails sent by Apex code; email sent through the Gmail or Outlook integration, Einstein Activity Capture or Marketing Cloud (not affected by the rule); the deliverability access level in Setup (no way to read it was found); whether each person's own address is verified (only org-wide addresses show it); an email alert started by a workflow rule, approval process or Apex (only flows that start it are named). Emails sent by Apex code are named at the top of the page too.

What it reads (`SELECT` and GET only, on the org's newest API version): `EmailDomainKey`, Tooling `AuthorizedEmailDomain`, `OrgWideEmailAddress`, `User` (email and type only; counts per domain are kept in memory), Tooling `EmailAdministrationSettings` (`Metadata`), `/limits/`, `FlowDefinitionView` and one Tooling `Flow` row per active flow (only the email steps are kept), Tooling `WorkflowAlert` (the list, then `Metadata` one request per alert with an org-wide sender), and `SenderEmailAddress` when a flow step names one. Checked read-only in a sandbox: all of these. Not verified: an email alert with an org-wide sender whose `Metadata.senderAddress` holds the address (the key exists and is empty for the other two sender types; the developer org's org-wide address could not be verified without clicking an emailed link, so no such alert could be made), the Setup wording of the substitute setting, and what Salesforce does for the Automated Process user.

Try it: `python dev/dev_server.py --no-org`, then open <http://127.0.0.1:8780/tools/email-check/email-check.html?demo=1> ("A normal org": verified, wildcard, authorized, unverified, subdomain, public provider, inactive key, flows decided when they run, unreadable parts; `?demo=unreadable` has the lists unreadable). The footer says "Read-only: nothing in Salesforce is changed."

## Who has this permission?

Use it when an auditor asks **who can do this, and how did they get it**: "who can delete accounts?", "who has Modify All Data?".
It is the question of "Where does a user get this permission?" the other way round, and it follows the same rules, so the two
agree for every user. The usual way is to open Setup, find each permission set that gives it and read its Manage Assignments list
one by one; this page does that for every profile, permission set and group at once.

1. Open **Who has this permission?** from the Salesforce Capability Pack button. Press one of the quick buttons (Modify All Data,
   View All Data, Manage Users, Customize Application, Author Apex) or choose the kind yourself: **A system permission**,
   **Access to an object** (then a level: Read, Create, Edit, Delete, View All or Modify All) or **Access to a field** (Read or Edit).
2. Press **Find who has it**. For a large org the page shows its progress and has a **Stop** button; if you stop, or part of the org
   could not be read, the answer says **"At least N"**.

The answer starts with one sentence ("214 active users have Delete on Account."). Under it:

- **The people**: name, username, profile and how each one gets it (the profile, a permission set assigned directly, or a group, naming the permission set inside the group). Only the rows on screen are drawn, so thousands of people stay quick. Search by name, username or profile, filter by profile or by where it comes from, or show only people who get it outside their profile. Users that are not people (automated process, integration and site guest users) are marked, not hidden. A row shows its first three places; the rest are named in the CSV and when you hover the row.
- **Where it comes from**: each profile, permission set or group that gives it, how many users it gives it to, and a link to it in Setup (when the page was opened from a Salesforce tab).
- **Not counted**: session-based permission sets and groups (they only count after the person activates them), assignments that ended or are not active, groups where muting removes it or that do not pass it on, and people who could not be checked.
- **Include inactive users** counts inactive users too (they cannot log in, so they are left out by default).

The rules are the ones of "Where does a user get this permission?": a group's combined permission set (with muting applied) is the truth for what a group gives; View All Data and Modify All Data cover object Read, View All, Create, Edit, Delete and Modify All as there, and View All Fields covers a field's Read, and the page names them ("which includes Modify All Data"). For a field, Read (or Edit) on its object is needed for the field access to work; **that was not checked for each person** here, and the page says so.

**Download CSV** gives one row per person and place (the filters apply), with one line for each place a person gets it from, so a person can have several lines (the page says so). **Copy for a ticket** copies the org name, the permission, the answer, the counts by place and what was not counted; it lists the people only when there are 25 or fewer, and otherwise says to use the CSV.

How it reads: from the permission side, not user by user. It reads every permission set, the groups and what is inside them, the object or field permissions of the one object or field, and then the assignments of only the profiles, permission sets and groups that have the permission or could cover it, 100 at a time, page after page. The people come with the assignments. Everything is a read (GET and SELECT); nothing is stored. A permission set or group you are not allowed to see cannot be found from this side. Not checked in this version: permission set licenses, sharing, and access to Apex classes and Visualforce pages.

Try it: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/who-has/who-has.html?demo=1> (a made-up org with a few thousand made-up people, covering a profile, a direct permission set, a group, muting, a session-based set, an ended assignment, an inactive user, Modify All Data, and a part that could not be read). Not yet checked in the user's own Chrome against a real org.

## What broke since yesterday?

Use it first thing in the morning: it shows what failed in this org since yesterday, in plain words, before users report it.
It is read-only (only `SELECT` queries and `GET` requests) and nothing is saved. It reads eight places side by side, each on its
own. What failed in the period: **Flows**, **Background jobs**, **Data loads**, **Deployments** and **Failed sign-ins**. What needs attention right now (it does not depend on the period): **Approvals waiting on inactive people**, **Limits nearly used up** and **Integrations that went quiet**. Results show as they arrive.

- **The period.** In the first panel, "Choose the period": since yesterday 12:00 AM (the default), the last 24 hours, the last 3 days, the last 7 days, or a date and time you choose. The page states the exact start and your time zone.
- **The answer at the top**, in up to three short lines (what failed, what needs attention, what could not be checked), with the total, for example "3 things failed since yesterday, 12:00 AM: 2 flows and 1 data load." A part that could not be read is never counted as clean: the sentence says "We could not check deployments." A list that was only partly checked is never called clean either: with 400 data loads in the period and the newest 100 checked, none failed, the sentence says "We found nothing that failed ..., but we did not check everything: only the newest 100 of 400 data loads were checked." (when some of those 100 could not be read, the numbers say so: "only 97 of the newest 100 data loads (400 in all) were checked") and the section is marked "Not fully checked". If only some parts lost the login, the sentence says what was found, then that the session expired and which parts were not checked. The sentence counts **things** (flows, job classes, loads, deployments); each section says how many **times** they failed.
- **Two kinds of finding.** The sentence never calls a limit at 86% a failure: "3 things failed since yesterday, 12:00 AM: 2 flows and 1 data load. 2 things need attention now: 1 approval waiting on an inactive person and the data storage limit is 86% used." With nothing: "Nothing failed since ... and nothing needs attention now. We checked ...". The badge of the second kind says "Needs attention", not "Failed".
- **Failed sign-ins** (needs the permission "Manage Users"). Login History rows in the period that Salesforce refused, with the same plain words as "Why can't this user log in?" and Salesforce's own text always shown. People and programs are told apart; a program that keeps failing comes first. A program is one user and one app, named in the line and in the first words ("2 programs refused (Vendor Billing Sync as Avery Singh, ...)"): another app signing in fine as the same user does not hide a refused one, and a refusal with no app name (a missing app key) is cleared only by a later sign-in of the same kind with no app name. A person who failed at the login page and then signed in again (browser or single sign-on) is not counted as failed (they are counted on their own line, for example "3 people failed and then got in"); a failure through a connected app is cleared only by that app. A person who has not signed in since, a lockout, and a program whose newest sign-in failed are counted. At most the newest 10,000 sign-ins are read and a cut is said. A failed sign-in with an unknown username never gets a row and single sign-on failures that never reach Salesforce are not here.
- **Approvals waiting on inactive people** (now). Approval steps waiting on an inactive or a frozen person (frozen is shown as "not checked" if it cannot be read): which record, the approval, the person, since when and who submitted it. Approvals waiting on a queue or group are not checked.
- **Limits nearly used up** (now). The org's usage limits (`GET /limits`): shown at 80% used or more and called used up at 100%; storage in MB; daily limits count the last 24 hours; limits that count what runs at one moment (concurrent) are left out with a note. A limit that is over shows "Left: 0, 35 over the limit" (the CSV has 0 in Left and "Over the limit by 35" in State). If no limit could be judged at all (every maximum is 0, negative or not understood) the section says "We could not judge any limit" and is never shown as clean.
- **Integrations that went quiet** (hint, not proof). A program that signed in on at least 5 different days of the 14 days before the period began and has not signed in since, and whose silence is longer than its longest gap before (so a Monday-to-Friday app is not flagged on a Monday morning; weekly ones are never judged). A server-to-server sign-in (JWT, client credentials, SAML bearer, username-password, SOAP and other API logins) is judged for each user and app. An app that people sign in to (refresh token, device) is judged as a whole: if anyone has signed in with it since the period began it is working, so one person who stopped using a phone app that others use is not flagged; an app nobody uses any more is, with "used by N people before". Silence is counted in whole days, so an integration that stopped only hours ago is not flagged yet, and a blocked app usually shows under Failed sign-ins first. Read as summaries (a summary answers at most 2,000 rows; reaching that is said and what could not be confirmed is not called quiet). An app may keep using a saved session.
- **A viewer who may not see everyone's data does not get an "all clear".** Once per reading the page reads your own permissions (GET only). Without "Manage Users" (or "Monitor Login History", where the org has it) Salesforce may show only your own sign-ins and no error: Failed sign-ins then says "Only your own sign-ins may have been visible ..." and is "Not fully checked", "no sign-in since" is not claimed, and Integrations that went quiet is not checked (nothing is read). Without "View All Data" (or "Modify All Data") Salesforce shows only some approvals: Approvals says so and is "Not fully checked". If the permissions could not be read the sections say that instead, and are also not clean. The top sentence, badge, headline, copy and CSV (`-not-complete`) all say it.
- **Stopped is not failed.** A data load or an Apex job that was stopped before it finished (nothing refused, no errors) is listed on its own line ("often on purpose") and never counted as failed; the section's sentence says it once ("1 load was stopped before it finished, not counted as failed."), and a section with only stopped things says "Nothing failed, 1 stopped". Stopped Apex jobs are grouped by class (when, how many times, who started them); each stopped data load is its own line (when, who started it, object, what it did, rows processed). Both are also rows in the section's CSV.
- **Each section** shows its count, a plain sentence, the details (open them), a link to the matching Setup page, and a CSV for Excel. A section with nothing says what was checked. A section that could not be read says so in its own colour and words.
- **A list of API versions that could not be read is not called clean.** The page then uses an older API version, so rows about newer features may be missing. With nothing found the sentence is "We found nothing that failed ..., but failures in newer features may be missing.", every section shows "Not fully checked", and the note near "Read at" (also in the copy and every CSV) explains it. If the session has expired (only that read got a 401) the note says so and asks you to reload the Salesforce tab, then press Refresh; when the sections also lost the login, only their wording is shown.
- **A file that is not the whole story says so.** When something was cut or not checked (for example scheduled jobs, a deployment whose reason could not be read, or the API version list), the CSV file name ends in `-not-complete` and its last lines start with `Note:` and repeat the page's sentences; the same notes are in the copied summary. A complete file has neither.
- **Copy for a ticket** (under the answer) gives plain text for the morning call with the same facts (short: for a deployment, the first problem and how many others). **Download CSV for Excel** in each section holds every fact the page shows, and for a deployment every problem it read.
- **Deployments say what went wrong.** For the newest 20 failed deployments the page reads the deployment's own result and shows, as text, the first 5 components that failed (type, name, line and problem), the first 5 failed tests and the first 5 code coverage warnings, then "and N more". It also shows the change set's name when there is one and the deployment Id. If one reason cannot be read, that deployment says so and the others still show. A deployment or validation that passed is never read.
- **A page left open for a day** finds the login again at every Refresh: after the session expired, reload the Salesforce tab (log in if it asks), then press Refresh. If the browser is now logged in to a different org, the page says so and reads nothing.
- **A page left open past midnight** says "press Refresh for a new reading" next to "Read at", because "since yesterday" has moved on.
- **A start you cannot use** (empty, in the future, or before the year 2000) shows a plain message and clears the earlier results.
- **What it cannot see** is written on the page: flows that handle their own error with a fault path, runs Salesforce no longer keeps, and screen flows (not tested).

The footer says "Read-only: nothing in Salesforce is changed." In the demo, the help is a closed "Things to try in this demo" fold.

What the new sections read: `LoginHistory` (rows of the period, newest first, picked out in the page because Status cannot be filtered), `ProcessInstanceWorkitem` (with `ActorId IN (SELECT Id FROM User WHERE IsActive = false)` and the same for `UserLogin.IsFrozen`), `GET /services/data/vXX.0/limits`, and `LoginHistory` summaries (`GROUP BY` user, app, type, status and `DAY_ONLY(LoginTime)`; then, for what could be quiet, the sign-ins since the start by user or, for apps judged as a whole, by how they sign in: Salesforce cannot filter Login History by app name), and `PermissionSetAssignment` with the permission fields of its permission set, for you only.

What each section reads: flow runs that ended in an error (`FlowInterview`, repeats grouped by flow, step and message; the Error text has links in it, so tags are removed and it is shown as text); Apex jobs with a failed status or errors (`AsyncApexJob`, grouped by class) and scheduled jobs in an error state (`CronTrigger`); Bulk API loads (`GET /jobs/ingest`, 2.0 and the older 1.0 ones, which Salesforce lists in no fixed order, then the detail of at most 100 loads in the period, three at a time, because only the detail has the count of failed rows; exports, which are queries and not loads, are left out); deployments that failed, partly succeeded or were canceled (Tooling `DeployRequest`, and for the newest 20 the deployment's result at `/metadata/deployRequest/<id>?includeDetails=true`). Each read has a cap and the page says when it was hit. Nothing is written, and row data and result files are never fetched.

Try it without an org: <http://127.0.0.1:8780/tools/what-broke/what-broke.html?demo=1> (a made-up org with failures and things needing attention of each kind, one made-up org with parts that could not be read (and a viewer without "Manage Users"), one where nothing failed and one where a long list was only partly checked).

## Search the Setup Audit Trail

Use it when you need to know **who changed what in Setup**. Setup's "View Setup Audit Trail" page shows only the latest
changes and tells you to download a file for the rest. This page looks through every change of the period you choose and
lets you search and filter them on the page, so the download is not needed. It only reads (`SELECT` on `SetupAuditTrail`),
and nothing is saved. The footer says "Read-only: nothing in Salesforce is changed."

1. Open **Search the Setup Audit Trail** from the Salesforce Capability Pack button. Nothing is searched yet.
2. Fill in the top panel (its heading is "Find a change"), top to bottom: the **words** box (the one search box), **When** (Last 24 hours, Last 7 days, **Last 30 days** (the default), Last 90 days, Everything Salesforce keeps (about 180 days), or Choose dates, where the last day is included and days are your own days), **Type of change** (All changes, Flows, Permission sets and profiles, Fields and picklists, Page layouts and Lightning pages, Apex and Lightning code, Logging in as another user), and, if you like, a **Person** (labelled "Person (leave empty for everyone)": a name, a username, an email or a user Id). **Search** is on its own row below.
3. Press **Search** (or press Enter in the words box). The page looks through the whole period, with no step to press for older changes: "Looking through the changes... 48,000 of 254,127 checked. 12 found so far." You can search, filter and read the results while it runs. **Stop** keeps what was found. When it is done it says how many were found and that everything from the first date to the last was checked ("Found 12 changes. All 25,431 changes from <date> to <date> were checked.", or "Showing all 25,431 changes from <date> to <date>." with no words or filters). If it was stopped, lost the connection or reached the most the page can hold (1,000,000 changes), it says "Found 12 changes so far. Not everything was checked: 24,000 of 104,966, back to <date>." and a yellow box says that older changes were NOT checked. **Keep searching** then goes on from there (not at the limit: choose a shorter period or a type of change). Pressing Enter again, or changing the words, filters the results you already have; changing When, Type of change or Person keeps the results and says they are for the earlier choice until you press Search.
4. If nothing is found and everything was checked, the page says so and offers one button to search everything Salesforce keeps (about 180 days) with the same words; with a type of change chosen it also suggests All changes. With the type Flows, a tip says Salesforce does not write a "Renamed" line for every flow name change: each version of a flow keeps its own name, so also search the flow's API name.
5. **Person**: after you pick one, "Their part in the change" offers **Changes made by them** (Salesforce looks for them in the whole period. It also finds changes where Salesforce recorded them as a second user, which happens with Login As; the exact meaning of that field is not proven, so the page claims no more), **Changes made to them** or **Both**. Salesforce cannot search for who a change was made to, so the last two read every change in the period and look for their Id, username, email or name. A match by name alone is marked "Matched by name only. It may be another person with this name." and counted apart from the sure ones (for "to" and "both"; with Changes made by them every match is sure): "6 changes may be about them. 0 are certain. 6 match by name only, so they could be about another person with the same name." **Changes made to them** does not look at who made the change (being the maker does not prove the name in the text is them). Another user recorded with a change is worded "Another user is recorded with this change (for example through Login As): <username>"; the page does not claim more.
6. Narrow the results (none of this asks Salesforce anything): the words (all words, in any order, "quotes" for an exact phrase, a minus sign to leave one out; they match the plain name of the kind of change and Salesforce's own code); the lists **Area of Setup**, **Kind of change** and **Person** (tick to show only those, or **Hide**); the ticks **Only changes with another user recorded** and **Only changes from a managed package**. Salesforce's own codes get plain names from a fixed table (for example "Flow version created", "Picklist value added", "Apex class access turned on (permission set)"), or the code split into words when it is not in the table. Several codes can share one name (for example a field on a standard object and the same change on a custom object); the **Kind of change** list then has one row per name with the counts added up, and choosing or hiding it covers all its codes. Codes ending in "Custom" are fields on a custom object, shown as "(on a custom object or metadata type)". Tick **Show Salesforce's own codes** to see the codes (in the list too); the code is also in every opened row. The headings of the lists say, for example, "9 areas", "1 kind", "12 people". The type "Logging in as another user" covers Login As in Setup and the Login-As access codes (`suOrgAdmin%`, `suLog%`); the login and logout codes of both kinds read "Logged in as another user" and "Logged out as another user". A code in small letters only with no separators gets a space after its first verb ("Changed somethingelse"), or "Other change (<code>)" when it starts with none. Active filters show as chips (the person's chip reads "Made by: ..." style: "Changes made by them: X", "Changes made to them: X" or "Made by or to: X"). The Clear button names what it clears (for example "Clear the person, words and filters").
   When nothing is found the line above says only "Found 0 changes." and the box below says the one true thing for the search that was made: for a search asked for the person "Nothing found. X made no changes from A to B."; for a person picked after a search of everyone "Nothing found. None of the 370 changes from A to B were made by X." ("are about X", "were made by or are about X"); for a type of change "No changes of the type Flows from A to B." A chosen last day is shown as its last second ("2026-12-05 23:59:59"). Salesforce keeps about 180 days: a period that ended longer ago says "Salesforce keeps about 180 days of changes. This period is older than that, so there is nothing to search." (no search-everything button); one that only starts earlier adds "Salesforce keeps only about 180 days, so anything older than that is not in this list." to the finished line, the copy and the CSV.
**Flow name changes** (a type of change, right after Flows): lists every flow whose name changed, with the old name, the new name, the flow's API name, when, who and how it is known. Salesforce does not write a "Renamed" line every time: each version of a flow keeps its own name, so this type compares the names a flow had, oldest first. It finds (1) Renamed lines with a different old and new name (the same line written twice within 2 seconds counts once), (2) a version saved again under a new name ("Version 2 was saved again under a new name": the "Created" line for a version that is still known, with another name than the line before it; the person is whoever wrote that Created line), (3) a new version saved under a name that differs from the closest lower version (a deleted version still tells its name; a version number used again after a deletion is handled), and (4) one version that shows another name later on an Activated or Deactivated line. Only (1), (2) and the version just below in (3) name a person; for (4) and for a jump over several versions the person is "Not recorded", and where nobody is recorded the page says that the people on the lines it is based on made those changes, not necessarily the name change. Lines like "Deleted flow version #-2" (a minus number) are not deletions: Salesforce writes them when someone saves over the same version, so they are ignored completely (a plain "Deleted flow version #2" is a real deletion). A Renamed line for the same new name between the pieces of evidence is shown instead. It always reads everything Salesforce keeps, whatever When says (the note under Type of change says so once), and lists only the changes inside the period (a change of the same version counts at its later time). When the period leaves out name changes that were found, one line near the results says how many ("15 more name changes are outside this period. To see them, choose Everything Salesforce keeps in When and press Search."; with a person picked it counts only theirs; it is also in the copied list and the CSV). A person picked works as "changes made by them" in memory; rows with nobody recorded are left out and the page says how many. The lists and ticks are hidden for this type, and choosing another type puts the Person box and the choice made before back. The column "How it is known" sorts by kind and then by version number. If not everything was read (a stopped search), name changes may be missing, but none is wrongly claimed: a new version is only listed when it was seen deleted or the flow was seen deleted, because an older line that was not read may have made the same version number before. Finding nothing is not proof that no name changed: the page only sees about 180 days and cannot see a name that changed before a flow's first change in the audit trail. Copy for a ticket, the copied list and the CSV carry the old name, new name, API name, how it is known and the changes it rests on. For the rows found by (3) over a jump of versions and by (4), the change happened somewhere between two pieces of evidence, so "When" there says "Between <first time> and <second time>" (table, opened row, ticket text and copied list), never one exact time; the CSV keeps one plain date in each of its first two columns (the later time, so Excel can sort), headed "When, or latest it can have changed (your time)" and "(UTC)" in this type, and has two extra columns "Earliest it can have changed (your time)" and "(UTC)", filled only for those rows. Sorting and the period stay on the later time. A line end inside a name is a space in the ticket text and the copied list.

7. The table shows When (your time zone), Who, Area of Setup, What changed and Kind of change. Click a heading to sort. Click a row to open it: every fact, **Copy for a ticket**, **Only this kind** and **Only this person**. It draws 200 rows at a time with **Show 200 more**. **Copy for a ticket** (under the list) puts up to 100 changes in plain text; **Download CSV** gives every change that matches, in the current sort. Both start with the period, type of change, person and filters. A list that is not the whole period says so in the copy and in the file (also when it is made while the search is still running), and a copy or file is always made from the finished filter.

When you type two or more words, the changes that have the words together and in the order you typed (for example "Sales User" or "Sales_User", but not "Sales Cloud User") are listed first, then the ones that only have the words apart, each group in the order you sorted; a note says how many came first. Which changes match does not change.

It stays smooth with a very long list: the page works in small slices, drops an unfinished pass when you change a filter, and looks only at new changes while results arrive (tested with 650,000 changes: no slice over 100 ms, the result within a second).

What it reads (`SELECT` only): `SELECT Id, Action, Section, Display, CreatedDate, CreatedById, CreatedBy.Name, CreatedBy.Username, DelegateUser, ResponsibleNamespacePrefix FROM SetupAuditTrail WHERE ... ORDER BY CreatedDate DESC, Id DESC`. The first answer says how many changes the period has; later pages are asked for six at a time through the `-<offset>` ending of `nextRecordsUrl` and handed over in order (if the address has no such ending, one page at a time; a short or missing page is never called complete). A lost connection or a server error is tried again twice; a refusal is not. The period, the type of change (`Action LIKE '%flow%' OR ...` from a fixed list) and, for "Changes made by them", the person (`CreatedById = <Id> OR DelegateUser = <username>`) go in the query; Salesforce refuses a WHERE on Section and Display, so words are searched in memory. Salesforce keeps about 180 days.

Try it: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/audit-trail/audit-trail.html?demo=1>. The demo has 518 made-up changes dated from the moment you open it (Riley Quinn recorded every way, a hidden maker, Login As, a flow that was renamed, a flow whose name changed with a new version and has no Renamed change, and texts such as `=...` and `<img ...>` that show as plain text), slow enough to try Stop and Keep searching. Add `&fail=1` to lose the connection part way (then Keep searching) and `&many=650000` for a very long made-up list (demo only).

## Why does this case have this owner?

Use it when you are asked **"why did this case go to that queue or person?"**. It starts from a case (the one open in the
tab, or a case number, Id or link you type; with a case chosen, the box sits behind "Use a different case") and shows, in this order, what Salesforce has that can answer it. Salesforce's own
way is the Case History related list, then Setup > Case Assignment Rules (open the active rule, read the entries in order), then
Flow Builder for flows that set the owner; this page puts the five together and does the matching for you. It is read-only.

1. **Who changed the owner, and when.** From the case's history (`CaseHistory`, fields Owner and "Owner assignment"): one line per
   change with who made it, when, and the old and new owner (user or queue). Salesforce stores two rows per change; the page shows one.
   A change made by Automated Process (Salesforce's background user) is marked as possibly done by a flow or process. If the case has no
   owner change it says so, and if no case in the org has any owner history it says the Owner field is probably not tracked and where to
   turn that on.
2. **Case assignment rule.** The active rule's name, and its entries in order with the number, the criteria in plain words (field
   labels, picklist labels), who it assigns to (user or queue, by name) and whether this case matches **today**: Matches, Does not
   match, or May match. The first entry that matches wins, as in Salesforce; entries after it are marked as not reached. An entry
   that uses a formula, or a field of another object (Account or Contact), is always "May match" and its formula is shown as text,
   never guessed. When a "May match" entry stands before the first match the page says the answer depends on it. A rule runs when
   a case is created (or when someone ticks "Assign using active assignment rules"), so today's match can differ from what matched
   then; the owner history shows what happened.
3. **Escalation rule.** The active escalation rule's name, and its entries in order, each with the number, the criteria in plain words,
   whether this case matches **today** (Matches, Does not match or May match, worded as in section 2: a formula, or a field of another
   object, is always "May match" and the formula is shown as text), and what its actions do in plain words: after how long, who the case
   is reassigned to and who is notified, and the clock (plain time or business hours, counted from when the case was created or last changed).
   The first entry that matches wins. The page says whether the case is marked as escalated (a rule, a flow or a person can set that mark,
   so it does not say which) and, when it can, when the first action is due. If the entry stops when the case is changed and the case was
   changed after it was created, the page says the escalation may already be off for this case and gives no due time. If the history shows
   an owner change to the person or queue that an action reassigns to, and the change is not earlier than that action's time after the case
   was created, the page lists it as something an escalation **could explain**. It never says an escalation was the cause. If no escalation
   rule is active it says so. If the entries cannot be read it says why in a short line, the other sections still work, and Salesforce's own
   text is under the technical details.
4. **Flows that set the owner.** Active record-triggered flows on Case and Process Builder processes on Case that have a step setting
   Owner ID, with the flow name, when it runs (before or after the save, create or update) and the step. They are always "may have
   set the owner": the page does not know a flow ran for this case. It says "fits" only when the history shows an owner change by Automated
   Process at the time the case was created. Other active flows (screen, scheduled, autolaunched, or triggered by other objects) are only counted;
   "Where is it used?" searches them.
5. **Omni-Channel.** If the org has Omni-Channel, the case's pending routing request (queue, the queue's routing configuration,
   skills-based or queue-based, ready or not) and its agent work (status, which agent, requested, assigned, accepted, declined,
   closed, required skills). If not, one line says Omni-Channel is not on.

**Copy for a ticket** puts all five, in plain text, on the clipboard.

What it reads: `Case`, `CaseHistory`, `AssignmentRule`, the user and queue names, `FlowDefinitionView` and the Tooling `Flow` contents,
the Omni-Channel objects (`PendingServiceRouting`, `AgentWork`, `QueueRoutingConfig`, `SkillRequirement`, `ServiceChannel`) when they exist,
the entries of the Case assignment rule and of the Case escalation rule. The entries can only be read through the Metadata API, so the extension makes the one fixed read-only
`readMetadata` request it already makes for sharing rules (now for types AssignmentRules and EscalationRules, name Case); it changes nothing. If the assignment rule read fails
(for example no permission) the page says "Assignment rule entries could not be read (reason)" and still names the active rule.

**See all case routing rules** (a link at the end of "The case" panel, `tools/case-routing/case-routing-all.html`, no menu button of its own; that page starts with a "Back to one case" link) goes the other way,
for an admin cleaning up routing, and works without a case. One page lists every Case assignment rule (the active one first and marked, the others marked
Inactive) with its entries in order, the criteria in plain words (field and picklist labels, the boolean filter, a formula entry shown as text), who each entry
assigns to (a name, or the name as written plus "not found") and its email template; every active flow that sets the case owner (when it runs, the step, and what it sets the owner to: the queue or user name when the Id is typed into the flow, the variable, formula or constant it comes from, a Get Records step in words (which object it looks up and by what), or a plain note that the value is worked out while the flow runs); and every
Omni-Channel routing configuration (routing model, priority, capacity, push timeout, overflow assignee, the queues that use it and whether each takes Cases, with the queue's API name added when two queues share a label, and the queues that take Cases but
have none, folded until you search or open the list). One search box narrows all three lists (typing a queue name finds the flows that send cases to it), with "showing X of Y" per list (a routing configuration found only through a queue's name shows just those queues, "2 of 6", on the page and in the file; the words active and inactive mean a rule's or flow's status). **Download CSV** saves one row per entry, flow step and
configuration with queue (a Section column first, and the queue's API name), and always the note on how many flows were looked inside, even when your search shows no flow. It says "looked inside X of Y active Case flows" and names the flows it could not open or did not open
because of the limit of 80 (and says when the total may include processes on other objects that were not opened); each of the three lists fails alone. Same reads as above, plus `QueueRoutingConfig`, the queues and `QueueSobject`; read-only. Escalation rules
are not on this page. Demo: `?demo=1` on `case-routing-all.html`.

Not covered: assignment done by Apex or by an outside system, whether a flow
actually ran for this case, other active flows beyond the Case ones, and the case as it was when a rule last ran (the rule is checked
against the case as it is now).

Try it: `python dev/dev_server.py --no-org`, then open <http://127.0.0.1:8780/tools/case-routing/case-routing.html?demo=1> (a made-up case).
Against an org: `--target-org <alias>` and `?dev=1&record=<case Id>`.

## Did everything reach production?

A read-only page for the day after a go-live. Step 1, "Pick the other org", takes the other org from the orgs open in this browser (log in to both, each in its own tab; a closed "How this works" fold sits under the step). Step 2, "2. Confirm From and To", is where you
check which one is "From" (where the work was built) and which is "To" (where it should have arrived), and press **Compare the two orgs**. The footer says "Read-only: nothing in Salesforce is changed."
It lists only what is in "From" but is missing or switched off in "To", in five groups:

- **Flows**: active in "From", but missing in "To", or there but not active (a draft, or switched off).
- **Validation rules**: missing in "To", or active in "From" and switched off in "To". Matched by object and rule name.
- **Scheduled jobs**: scheduled and running in "From", but not scheduled in "To", or there but paused or ended. Only jobs a person scheduled by name (scheduled Apex) can be matched; the page says how many scheduled jobs it left out, and why. A job whose name ends in a generated number (for example `Name_1796955422381`) is matched by its name without that number, and only when the rest of the name is the same; if one org has several jobs with the same name, only how many are scheduled is compared, never which one is which.
- **Custom fields that are missing**: in "From" but not in "To". An object that is missing as a whole is ONE row, with its custom fields listed under it; the page says both numbers (whole objects with their fields, and single fields). Rows are grouped by object, installed-package items by package, and you can search and hide a whole group. Items from an installed package say to install or upgrade the package, not to deploy. Custom fields of objects Salesforce does not name to this page (often Data Cloud objects) are not compared; the page says how many, once, near the top.
- **Custom fields nobody can read**: in both orgs, some profile or permission set can read the field in "From" and none can in "To". Fields Salesforce does not allow to have access settings (required fields, master-detail fields) are never listed here; a note says how many. A field whose access settings could not be checked is listed by name under "Could not be checked" and is not counted as a difference.

Each row says in plain words what is wrong and what to do in Setup. Everything is matched by API name (with the package prefix), never by Id,
and capital letters do not matter. Two flows with the same label but different API names are two flows.

- **The top line.** One short sentence with the counts per kind ("64 flows, 4 validation rules, 1 scheduled job and 7 custom fields are missing or switched off in <To>"), then in a few words what was not fully compared; the details are in the lines below it.
- **Direction.** The page names each org and says which is production. The production org is "To" by default; an org whose trial date could not be read is shown as "type not known" (never as Production) and you choose the direction. If neither or both are production it says so, and you choose with **Swap**. The same org on both sides is refused.
- **Hide what is expected to differ.** The **Hide** button on a row removes it from the lists, the counts and the download. A "Hidden by you" box shows how many are hidden and brings them back. Hidden rows are kept only while the page is open.
- **Download.** The differences shown, as a CSV for Excel. The file has the same rows as the page. If anything was not fully compared the file says so in a note line, and so does a count of hidden rows.
- **Not compared.** A list that could not be read in one org (or only partly, or you pressed **Stop**) is shown as "not compared" with the reason, never as a difference, and the page never says everything arrived while any kind was not compared.
- **What it does not compare.** The page lists this itself: whether the inside of a flow or rule is the same (a separate tool will come later), things that exist only in "To", flows not active in "From", when a job runs, standard fields and field types, and everything else in the org.
- **Time.** In a big org the field access settings are about 180,000 rows and take a couple of minutes; the page shows how far each list has come and shows each kind of difference as soon as it is read (with "not final yet, not an all-clear" until everything is read). Changing the org or pressing Swap during a read stops it. Nothing is saved.

Try it without an org: `tools/go-live-check/go-live-check.html?demo=1` (made-up orgs; pick "Example Sandbox" to see every kind of difference, or "Example Partner Sandbox" to see a list that could not be read).

## Record Finder

For an admin who knows only part of a name, number or phone number and wants the record, without writing a query.

1. Pick an **Object** (Account, Contact, Lead, Opportunity and Case are listed first; type to find any other).
2. Type any part of a value: its start, middle or end. Press **Enter** or **Search**.
3. Click a result to open the record in a new tab. **Found in** shows which fields matched, with the matching part marked. For some objects (List View, for example) Salesforce may have no record page: the page says so, and if a link shows an error, that is why.

- **Fields searched.** At first the record's name field, every phone field (also text fields whose name says phone, fax or mobile) and record numbers (auto-number fields, and fields whose name ends in "Number", such as Account Number). Under **Choose fields to search** you can tick any text, text formula, phone, email, web address or auto-number field. Picklists, numbers, dates, lookups, Ids and long text cannot be searched.
- **Phone numbers** match with or without spaces, dashes, dots and brackets, and a "(0)" can be typed or left out. Leave off the country code to find numbers stored with it and without it, and leave off a leading 0 to find numbers stored with a country code. Two numbers in one field (` / `, a comma or a semicolon between them) are never joined into one.
- **Capitals** do not matter; **accents** do ("muller" does not find "Müller").
- **Created** narrows the search: this month, last 90 days, this year or last year (only for objects that record when a record was created).
- **Up to 50 records** are shown, sorted by name. With more, the page says so: they are the first 50 Salesforce returned, not the newest or the first by name.
- **Slow searches.** After about 10 seconds the page says it is still searching; large objects can take up to 2 minutes. **Stop** keeps what was found. If Salesforce gives up, the page suggests narrower searches (a Created choice only when it lies inside the one you have) and, from "Any time", can search this year only.
- **Never a false "nothing found".** "No records found" is shown only after a search that finished. A search that failed, was stopped or timed out says so.
- Only records you can see are found. The page only reads.

Try it without an org: `tools/record-finder/record-finder.html?demo=1` (made-up data; "Things to try in this demo" has more than 50 matches, a slow search, a timeout and failed reads).

## All fields of this record

For an admin who has a record open and needs a value that is not on its page layout. Open a record, click the icon and choose
**All fields of this record**. The page also takes a pasted record Id (15 or 18 characters) or the address of a record page, so it works
without an open record.

- **At the top:** the object, the record name, the record Id (with a Copy button), the record type if there is one, who created it and when, and who
  last changed it and when. **Refresh** reads the record again. The headings name the record (its name and object). If you start another lookup while one is still reading, the newest wins; an empty or invalid box shows its sentence and hides the earlier record.
- **Every field the Salesforce user may see**, sorted by label: the label, the API name and the type in plain words (for example "Formula, date" or
  "Text, part of Billing Address"), and the value. Salesforce only returns the fields you are allowed to see, so a field that is missing may be hidden
  from you by field-level security; the page says so once.
- **Values in plain words.** A picklist shows its label, and the stored value underneath when it differs (also for multi-select). A lookup shows the other record's name,
  with its Id underneath, also when it can point to several kinds of record (Owner, Name, Related To; the kind is added in brackets) and when the name field is not `Name`
  (a Case shows its case number). A lookup whose name cannot be read shows its Id and says so on the row; it is never shown as empty. A date and time shows in your time zone
  with the stored value underneath; a date without a time is written from its own parts, so it never moves to another day. A time of day is shown as stored (it has no date to move). Numbers,
  percent and currency use the field's decimal places (a whole number from 1000 to 9999, such as a fiscal year, has no thousands separator) (the currency code shows when the record has one, and the raw number when the shown one is rounded). A checkbox is Yes or No.
  A long text keeps its line breaks and folds after four lines with **Show all**. **(empty)** is not the same as 0 or No. File fields (they hold a file) are never downloaded.
  An address, a name or a geolocation shows once as one row; its parts also have rows, marked "part of ...".
- **Search and hide empty.** One box finds by label, API name or value (also the name shown for a lookup and the label of a picklist); every word must match, in any order.
  **Hide empty fields** hides the fields with no value. A line says "Showing 14 of 212 fields".
- **Copy and Excel.** Each row has **Copy** for its value (and one for its stored value). **Copy the shown fields** and **Download for Excel** both take the fields currently shown (the button says how many,
  or "all fields"): label, API name, type, value and stored value. The file is a CSV where a cell that begins with = + - or @ gets an apostrophe in front so Excel shows it as text (a plain negative number such as -96.797 does not), and the page says how many values that is, by the download button.
- **Changing a value (only with "Allow changes to Salesforce" on).** With the switch off the page is the read-only page above, with one quiet line at the bottom that says editing can be turned on in Settings. With it on, each field you may change has a **Change** button;
  the others say in a few words why not (a formula, filled in by Salesforce, an auto number, you have no permission or Salesforce does not allow it, rich text, encrypted text, a file, the record type, or a field that is made of parts: change the parts). An object that cannot be changed here
  (users, permissions, sharing, settings and other setup objects) says so once at the top and shows no Change buttons.
  - **The right input for each kind of field.** A checkbox is Yes or No; text and long text show how many characters of the allowed number you have used; a number, currency or percent is a plain number and never rounded (more decimals than the field holds are refused with a sentence);
    email, phone and URL; a date is a date picker; a date and time is read **in your own time zone, which is named beside it**, and is sent as the exact moment (a time the clocks skip on a daylight saving day is refused, a time they show twice uses the first and says so);
    a time of day is kept as typed. A picklist or multi-select offers **only the values that fit the record's record type** (read from Salesforce's UI API; the master record type when the record has none), and a dependent picklist only those that fit its controlling field **as it will be after your change**.
    If the allowed values cannot be read, the field's active values are shown with a note that the record type could not be considered. A current value that is not in the list stays visible as the current value and is not lost. Salesforce accepts a wrong value for an unrestricted picklist, so this page is the check.
    Changing a controlling field points at the dependent fields whose value no longer fits. A lookup takes a pasted Id or record address; the page reads the record (a query, never a record GET), checks that its object is one the field may point to, and shows its name before you can use it.
    **Make empty** is offered only where the field may be empty.
  - **Pending changes, then review.** You can change several fields. A short list shows each pending change (old and new) with **Undo**; the row of each shows what it will change to. **Review and save** opens the shared preview: the old and the new value
    (a picklist or lookup shows what you recognise, the label or the name, **together with** the stored value or Id), you type the number of records (1), and outside a sandbox the org's name. Search, hide empty, Copy and the Excel download always show the saved values, never the pending ones.
  - **After the save** the page reads the record again and shows what Salesforce has now, marks the fields that changed, and says when a value ended up different from what you typed (your org's automation) and which other fields changed with it. If Salesforce refuses (a validation rule, a required field, a locked record,
    a duplicate rule, no access), you see its own message in plain words next to the field it names, and what you typed is kept so you can correct it and review again.
  - **Safety.** A lookup of another record, **Refresh**, or closing the tab with changes that are not saved asks first. A change can only go to the record shown. If someone changed a field since the page read it, the page says so before the preview, and the preview itself refuses to save over a record that changed after it was made.
    Turning the switch off while you edit removes the controls, drops the changes that are not saved and says so. A save that is already running may still finish: the page then says the switch was turned off and, when the save ends, shows its true result (saved, refused, not sent or unknown) and keeps the result panel; after that nothing more can be edited or sent. If the switch is turned off just as you press Save, the page says nothing was sent. An editor that is open while a save runs is locked, with what you typed, until it ends. Typing the value Salesforce already has for a field with a waiting change removes that change. Nothing is stored: pending changes live in the page until you save, undo or close it. Nothing is sent without the preview and the typed confirmation.
  - **Not changed on this page:** the record type, rich text (HTML), encrypted text, files, and the parts of an address, name or geolocation are shown as a whole (their parts are changed one by one).
  - **Not checked in a real browser session of the extension** (the dev server and a Developer Edition org were used, see below), and not with a record type other than the master one (the test org has none), a multi-select field or a time field (the test org has none that can be changed).
- **When it cannot read.** Each of these gets its own sentence: an Id with no object (the prefix is not used by any object you can read), an object whose fields cannot be read this way, a record you are not
  allowed to read, a deleted record (found in the Recycle Bin), a record Salesforce cannot find for you (typo, gone for good or not visible to you), an expired login (reload the Salesforce tab) and a lost connection. Names
  of lookups that could not be read are counted in one sentence above the list. Nothing that could not be read is shown as empty; a field the record did not return says "Not returned by Salesforce".

What it reads (GET only): the list of objects, the object's field description, the record itself with a query (`SELECT FIELDS(ALL) FROM <Object> WHERE Id = '...' LIMIT 1`; when Salesforce refuses that for an object, the same query with the field names from the field description, split over several queries and merged; a part that fails leaves its fields marked "Not returned by Salesforce", with a sentence that says how many), and one `SELECT Id, <name field> ... WHERE Id IN (...)` per kind of linked record. A record is never read with a record GET (`/sobjects/<Object>/<Id>`), because that sets the record's Last Viewed Date and would change your **Recently viewed** list: this page does not change Recently viewed (checked in a developer org: the Last Viewed Date of a contact and an account was the same before and after). It reads with the org's newest Salesforce version, so fields added in a recent release are listed; if that version cannot be checked, the page says so. When no row comes back it checks `queryAll` for the Id to tell a deleted record from one that is not visible. A record with no record type (Salesforce's "master" record type) shows "No record type". Nothing is stored. With the switch off nothing is written; with it on only the shared writer in `shared/org-write.js` sends anything (see "Allow changes to Salesforce" below).

Not checked in the extension's own cookie session: the page was checked through the dev server (`?dev=1`) against a developer org. Try it: `python dev/dev_server.py --no-org`, then open
<http://127.0.0.1:8780/tools/record-fields/record-fields.html?demo=1> (a made-up account; the page lists more Ids to paste, for each error and for a 650-field object). Against an org: `--target-org <alias>` and `?dev=1&record=<record Id>`.
To try changing values: the demo with `python dev/dev_server.py --no-org` and `http://127.0.0.1:8780/tools/record-fields/record-fields.html?demo=1&changes=1` (the dev server stands in for the switch; the made-up org takes the saves in memory; the contact is locked and the task cannot be edited, to show the refusals), or against a throwaway **Developer Edition** org only: `--target-org <alias> --allow-changes` and `?dev=1&record=<record Id>`.

## Edit a related list

For an admin who needs to change the same field on many child records of one parent, for example the Title and Phone of the Contacts on an Account. Open a record, click the icon and choose **Edit a related list**. The page also takes a pasted record Id (15 or 18 characters) or the address of a record page. It is read-only unless **Allow changes to Salesforce** is on in Settings (off by default); with it off you can look at the lists but nothing can be edited or saved.

- **Pick the list.** The page lists the related lists on the parent record's page layout. Only lists whose child object this pack may change can be opened; the others are listed as "can't be edited here", with the reason.
- **The table.** Up to 200 rows of the list, in the related list's own columns, and an **Add a column** choice for any other field (an added column has a Remove button; a column with waiting changes is not removed). A dependent picklist works even when the field that controls it is not a column. When there are more rows it says "Showing 200 of N" (there is no paging: open a narrower list, or use "Import or update records" for more). A field that cannot be changed is read-only, with the reason.
- **Edit in place.** Picklists offer the values for that record's record type; a lookup takes a record Id or a record address; dates are dates; date/times are shown and typed in your browser's time zone. A changed cell is marked, each cell has Undo, and **Discard all** puts everything back.
- **Copy from the parent.** For records that no longer match their parent, for example Contacts after the Account moved. Tick the rows (or **Tick all shown**), press **Copy from the Account** and choose what to copy: an address (Billing or Shipping to Mailing or Other), the owner, or a field with the same name and kind on both. The page shows the parent's value and how many ticked rows hold something different (it will be replaced), are empty, or already match, then **Fill N rows** makes waiting changes: nothing is saved until you review and confirm. An address is copied as a whole (street, city, postal code, state, country; not latitude, longitude or accuracy), and an empty part of it empties that part. An empty single value empties the field, and the page says so first. If the copy would replace or remove a change you typed, the page lists it. Fields it cannot copy are listed with the reason, and a row that cannot take the value is skipped with the reason. The tick boxes are there only while changes are allowed.
- **Review and save.** **Review** lists every change (the record, the field, the old value and the new one). You type the confirmation, then every changed record is saved and each row shows its own result. When you press Review, the rows you edited are first checked against Salesforce: a row that someone else (or your org's automation) changed since the page read it is **left out** of the review, with the reason on the row and the values that differ; your changes on it are kept, and pressing Review again includes it. A row that was moved or deleted is left out too. When Salesforce refuses a change, the row and the field show its words.
- **What it changes.** Only the values you changed, as updates. It never creates, deletes or moves a record, and never changes users, permissions or sharing. It goes through the same preview and confirmation as "All fields of this record" (shared change panel).

Try it without an org: `python dev/dev_server.py --no-org`, then open <http://127.0.0.1:8780/tools/related-edit/related-edit.html?demo=1> (a made-up account with its contacts; the demo takes saves in memory). Add `&changes=1` to try changing and copying.

## What happens if I change this account's owner?

Use it before you change who owns an account. Open the account and press the tool, or paste the account's Id or its address. You can also choose the new owner. It only reads: it never does the transfer and never changes anything.

- **Choose how you will change the owner:** the Change Owner window (also in a list view's row menu), Setup's Mass Transfer Records, or an import, API, Apex or flow update.
- **Tick the same boxes Salesforce offers.** All start unticked, as in Salesforce, and the lists change at once.
- **Three lists with counts**, each line naming the option that decides it: what **moves**, what **stays** and what is **removed**.
- **What it found out (tested live in a developer org on 2026-12-21).** With no boxes ticked, the window and Mass Transfer move the owner's contacts, open opportunities, draft and in-approval contracts, draft orders, open activities, notes and attachments. Cases and closed opportunities stay unless ticked, and activated contracts never move. The account team and the teams on the moving open opportunities are deleted unless the keep boxes are ticked. Manual shares on the account and on everything that moves are always removed. A plain import, API, Apex or flow update moves only the account, and still deletes the account team and the account's manual shares. Mass Transfer without the keep-opportunity-team box also deletes other people's splits; the window does not.
- **Warning.** It warns when the new owner is inactive (Salesforce refuses it).
- **What it could not read** and which features are off in the org (teams, splits) are named on the page. It also says what it did not check: automation that runs on the change, sharing rules, custom objects and person accounts.
- **Copy for a ticket** and **Download CSV**.

Try it: `python dev/dev_server.py --no-org`, then open <http://127.0.0.1:8780/tools/owner-change/owner-change.html?demo=1>.

## Opportunity stage map

For an admin who inherits an org. One table, one row per opportunity stage, in the order Salesforce keeps them (inactive stages follow): the label (and the API name when it differs), what needs a look (**Needs a look**, next to the name), its type (open, closed won or closed lost), whether it is active, its probability and forecast category, one column per opportunity record type (with its sales process) saying whether the stage is in it, the sales processes that hold the stage (so a process no record type uses still shows), and the open opportunities on it. Tick **Show only stages that need a look** to shorten the table (stages that could not be fully checked stay, and the page says so), and **Download CSV** to get the rows on screen, in the order shown, into Excel. **Search stages** keeps the rows that hold every word you type (stage name, API name, type, "active" or "inactive", forecast category, what needs a look, sales process or record type). Click a column heading to sort, click again to reverse, and **Back to Salesforce's order** to undo it. Read-only.

A stage needs a look when it is active but in no sales process (only in an org that has sales processes; not in one with no opportunity record types, but still when the record types could not be read, because there may be some), inactive but still on open opportunities, on open opportunities without being in the stage list at all, or (active stages only) its probability and forecast category are worth a second look: a won stage that is not 100% and Closed, a lost stage that is not 0% and Omitted, or an open stage that is Closed, at 100%, Omitted at 50% or more, or Commit below 50%. "Check this" means just that: it may be on purpose.

What to know:
- The open opportunity counts include only the opportunities you can see.
- Salesforce leaves inactive stages out of sales processes, so their record type cells say "Not listed", not "No".
- A read that fails is named on the page, its cells say "not checked" or "not read", and the page does not say that nothing needs a look.
- Sales paths are not read.

Try it: `python dev/dev_server.py --no-org`, then open <http://127.0.0.1:8780/tools/stage-map/stage-map.html?demo=1> (made-up data; "Things to try in this demo" also shows an org with no record types, a sales process that cannot be read and many record types).

## Forecast setup check

For an admin who looks after forecasting: the setup gaps that make a forecast wrong, each with where to fix it in Setup, and **Download CSV** to get the list into Excel. Read-only.

It lists:
- **Roles with no forecast manager** that have roles below them, and people allowed to forecast in them or only in those roles below (a gap in the roll-up). A role with nothing below it rolls up to the manager above, so it is not listed; a top-level role with nothing below it is not judged. A role you left without one on purpose can be ignored. Portal roles are left out.
- **Forecast managers who are inactive** (roles and territories).
- **Inactive users still allowed to forecast.**
- **People with no quota for the current month or quarter** (whichever your org forecasts by), judged per forecast type and, for territory forecasts, per territory. One row per person.
- **Territories with no forecast manager** that have people allowed to forecast in them, or only in territories below them.

What to know:
- Quotas are checked only if you have **View All Forecasts**. Without it Salesforce leaves quotas out without saying so (Manage Quotas is not enough), so the page says "not checked" instead of calling them missing.
- Long lists: the search box filters every check as you type, by name, username, role or territory, what is wrong or what to fix (every word you type has to match). Each check shows its first 100 rows, with buttons to show 100 more or all. The search box and the column headings stay at the top while you scroll.
- To see one role or territory only, pick it under **Role or territory**: everything below it is included unless you untick **Include below it**. Typing lists the places with that name first. The list shows where each place sits and its number of gaps, and has an entry for people with no role; until you type, the places with the most gaps come first. If you do not know the name, click **Browse**: the same places as a tree, most gaps first at each level. Open a place with its arrow, click its name to pick it. With the keyboard: the arrow keys move and open, Enter picks, Escape closes. The filter works together with the search; **Clear** gets everything back. The line under the search box counts the gaps; while either is on it also gives each check's count, which jumps to it.
- **Download CSV** always has every gap, whatever the search and filter show. The first column, **Row type**, separates the gaps ("Gap") from what was not checked and the notes, so you can sort or filter on it in Excel. In Excel, the **Role or territory** column finds the rows of one role (people directly in it), not what is below it; a person's missing territory quotas are named in **What is wrong**. To see a region or territory with what is below it, use the filter on the page. A very long list of names runs on into "Gap, continued" rows.
- How to fix is said once above each table; each row says in a few words what to do.
- Roles or territories that share a name are shown with where they sit, as "Parent > Child > Name".
- If someone moves to another role, or is taken out of a territory, Salesforce clears them as its forecast manager, so it then shows as having no manager (by the rules above).
- A check that could not run is named on the page and never shown as an all-clear. "Nothing to fix" appears only when every check ran. If your org simply does not use one kind of forecast (role-based or territory), it can still say "Nothing to fix", followed by which kind was not checked.
- If no active user is allowed to forecast, the page says so and where to turn it on.
- Each fix can be done as worded: when there is nobody to choose as forecast manager, it says to add or enable someone first.
- The page links to Forecasts Hierarchy, Forecasts Quotas, Territory Models, the user's Setup page and, when forecasting is off, Forecasts Settings.
- If forecasting is turned off, the page says so and where to turn it on.
- Not checked: quota amounts, product family and forecast group quotas, other periods, delegated forecast managers and adjustments, and people who own opportunities but are not allowed to forecast. The page lists the rest under **What is checked**.

Try it: `python dev/dev_server.py --no-org`, then open <http://127.0.0.1:8780/tools/forecast-check/forecast-check.html?demo=1> (made-up data; "Things to try in this demo" also shows forecasting turned off, no View All Forecasts, a failed read, no territory forecasts and a large company with about 3,000 gaps).

## What happens if I merge these accounts?

Use it before you merge duplicate accounts, while you can still stop: a merge cannot be undone. Open one of the accounts and press the tool, then add the Id or address of one or two others (Salesforce merges at most 3 accounts at a time). It only reads: there is no merge button, nothing is changed and nothing is stored.

- **Which account will you keep?** Each choice says how many values would be lost and how many related records would move. Changing it redraws the page without reading again.
- **Refusals and checks:** what would make Salesforce refuse the merge (for example when the account you keep is below a duplicate in the account hierarchy), and what to look at first.
- **Validation rules on the kept account:** each active Account rule is marked "Would refuse the merge", "Passes" or "Could not be worked out", with the reason and the formula (folded). The page works out only simple formulas (checkboxes, blank or not, picklist, text and number values, joined with AND, OR and NOT); anything else is "Could not be worked out", never "Passes". The marks use the values the kept account has now; values you pick on the merge screen, or a flow or trigger, can change the result.
- **Fields that differ:** one column per account. The kept account keeps its own value for every field, even an empty one, so a duplicate's value is lost unless you pick it on Salesforce's merge screen or set it on the kept account first. Fields that are not on the kept account's page layout, or are read-only there, are marked (not the owner).
- **Related records:** counts per duplicate, what happens to each kind, and whether that was tested.
- **What it could not read** is named on the page and is never shown as an all-clear. A feature that is not turned on in the org, or that you cannot see, is named too. It also lists what it did not check, such as whether a rule that could not be worked out refuses the merge, and what flows and triggers on Account do.
- **Copy for a ticket** and **Download CSV**.

The rules were measured in a developer org on 2026-12-21 with merges run from Apex, not from Salesforce's merge screen. Related contacts were measured the same way in a scratch org on 2026-12-25; see `docs/tools/merge-check.md`.

Try it: `python dev/dev_server.py --no-org`, then open <http://127.0.0.1:8780/tools/merge-check/merge-check.html?demo=1>.

## Install (unpacked, for your own browser)

New to GitHub or to loading an extension? Follow the [step-by-step instructions](../README.md#get-the-chrome-extension) in the main README.

**Easiest: the one-click download.** Download
<https://github.com/fulton916/Salesforce_Capability_Pack/releases/latest/download/salesforce-capability-pack-extension.zip>
and unzip it. `manifest.json` is at the top of the unzipped folder. Then:

1. Chrome or Edge: open `chrome://extensions` (Edge: `edge://extensions`).
2. Turn on **Developer mode**.
3. **Load unpacked** → choose the unzipped folder (the one with `manifest.json` directly inside).
4. Pin the extension (puzzle icon → pin).

**Or from a checkout of the repository:**

1. Copy the `chrome-extension` folder anywhere (it must not contain a file or folder whose name starts with `_`, such as `__pycache__`; Chrome refuses to load it).
2. Chrome or Edge: open `chrome://extensions` (Edge: `edge://extensions`).
3. Turn on **Developer mode**.
4. **Load unpacked** → choose this `chrome-extension` folder (the one with `manifest.json` directly inside).
5. Pin the extension (puzzle icon → pin).

To share it with a team without the Chrome Web Store, zip this folder; each person
loads it unpacked. For a managed rollout, an admin can publish it as an unlisted Web Store item or
push it by policy.

## What your user needs

- API Enabled.
- View Setup and Configuration (to read permission sets, groups and their permissions).
- For User access summary and comparison, also access to see users.
- For "Why did this fail?", permission to see debug logs (seeing other people's logs may need more; ask your administrator).
- For Where does a user get this permission?, access to see users, permission sets, groups and their object and field permissions (View Setup and Configuration is normal).
- For Why can't this user log in?, access to see users, Login History, Verification History and profiles (View Setup and Configuration, plus Manage Users for Login History, is normal). A part you cannot read is named on the page, never shown as fine.
- For Will this email be delivered?, access to see DKIM keys, Authorized Email Domains, org-wide addresses, users, flows and email alerts (View Setup and Configuration is normal). A list you cannot read is named on the page, and no domain is then called "not verified".
- For Forecast setup check, View Setup and Configuration; to check quotas, also View All Forecasts.
- For Search the Setup Audit Trail, View Setup and Configuration (the same permission Setup's audit trail page needs).
- To name Apex classes and pages: read access to them is normal with View Setup. Items it cannot
  name (some apps, custom permissions and connected apps are listed by no source) are kept by Id. In one org they are
  compared by Id; when you compare two different orgs they are left out and a note says how many on each side.

## How to use

1. Open any page of the org in Chrome (Lightning, Setup or Classic) and log in as usual.
2. Click the Salesforce Capability Pack button in Chrome's toolbar. On a Salesforce tab it shows "Connected to this org:"
   and one button for each tool: **Compare profiles, permission sets or groups** ("See what one permission set group, permission set or profile gives, or how two of the same kind differ"), **User access summary and comparison** ("See what a user can access, compare two users or the same person in two orgs (also their email and calendar connection)"),
   **Territory & role hierarchy** ("See the whole territory or role tree; export it for Excel"),
   **Why is this account in this territory, or not?** ("See which territory rule matched an account, or which line failed."),
   **Why can a user see this record?** ("Explain who can see the record open in this tab, and why"),
   **Record Finder** ("Find a record from part of a name, number or phone."),
   **All fields of this record** ("See every field of the record open in this tab, including those not on the page layout, with labels, values and API names"),
   **Edit a related list** ("Open one related list of a record, for example the Contacts on an Account, as a table, change values in place and save them all at once after a review; read-only unless changes are turned on in Settings"),
   **What happens if I change this account's owner?** ("Before changing an account's owner: see what moves, stays or is removed"),
   **What happens if I merge these accounts?** ("Before merging duplicate accounts: see what is lost, moved or refused"),
   **Where is it used?** ("Find the flows, Apex, page layouts, validation rules and other places that use an object, a field or a record Id"),
   **Field list for Excel** ("Pick one or more objects and get every field with its type, description, help text, required setting, picklist values and last change; search, filter and download for Excel"),
   **Opportunity stage map** ("Every stage, its probability, and which record types use it."),
   **Forecast setup check** ("Find forecast gaps: missing managers, missing quotas, inactive users."),
   **What broke since yesterday?** ("See in plain words what failed in this org and what needs attention now: flows, background jobs, data loads, deployments, failed sign-ins, approvals waiting on inactive people, limits and quiet integrations"),
   **Einstein Activity Capture (email and calendar)** ("See who is in each configuration and who is not connected; prepare adds, moves and removes for Salesforce Inspector"),
   **Page details for a ticket** ("Copy who you are, which org and which page, to paste into a
   ticket"), **Why did this fail?** ("See what failed, where and for which user, from a
   debug log") and **Where does a user get this permission?** ("Find every profile, permission set and group that
   gives a user one permission"), **Why can't this user see this field?** ("Pick a user, an object, a record type and a field, and find the one thing that hides it: object access, field access, record type, page layout or Lightning page"), **Who has this permission?** ("List every active user who has one permission, and
   how each one gets it"), **Why can't this user log in?** ("Find out why a user cannot sign in (inactive, frozen, locked, login hours, IP address, verification) and what to do"), **What breaks if this person leaves?** ("Before you deactivate someone, list what stops working (scheduled jobs, dashboards, integrations, approvals) and what needs a new owner"), **Will this email be delivered?** ("Find the sender addresses Salesforce will not send from because their domain is not verified, and the flows and email alerts that use them") and **Search the Setup Audit Trail** ("Find who changed what in Setup, without
   downloading a file") and **Why does this case have this owner?** ("Find out why a case went to its owner or queue: owner history, assignment rule, flows and Omni-Channel"), and **Did everything reach production?** ("After a go-live, compare two orgs and list the flows, validation rules, scheduled jobs and custom fields that did not arrive or arrived switched off"). On any other tab the buttons are greyed out; go to a Salesforce tab and click the icon again.
   The record button reads the record Id from the address of the tab. On a Salesforce tab with no
   record open it stays enabled, says "Open a record first", and the page opens with an empty record
   box.
3. The tool opens in a new tab, connected to that org.

### Compare profiles, permission sets or groups

At the top, **What do you want to look at?** has three choices: **Permission set groups** (the default),
**Permission sets** and **Profiles**. Everything below works the same for all three, with the words of the thing you
chose ("profile", "permission set", "group"). Both sides are always the same kind. Changing the choice clears both
picks, the saved files and the results. A single permission set is read from itself; a profile is read from the
permission set Salesforce keeps for it. They have no "What's inside", no muting, no update status and no "Comes from"
(nothing is built from other permission sets), so those parts are not shown and are not counted. The Summary has
name, API name, description, license (a profile: user license and user type), people assigned (total and active),
org and the counts. **Not compared for a profile:** page layouts, record type assignments, default apps, login hours
and login IP ranges (the page says so in Notes and in the report). Things are matched by API name, never by Id: a
permission set by its name (with the package prefix), a profile by its name. A saved file records its kind; loading a
file of another kind switches the page to it when the other side is empty, and otherwise says "This file is a saved
profile, but the other side is a permission set. Compare two of the same kind." and changes nothing. Files saved
before kinds existed load as groups. Two profiles of one org can share a name (a real org has two called "Authenticated Website"): picking both
live compares them as two profiles (the saved-file route and the other org match by name). Demo: `?demo=1&kind=permset` and `?demo=1&kind=profile` (and `&one=1`).

(The steps below say "group"; for a permission set or profile read it as that.)

1. Pick a group: type any part of the name or API name (words in any order), then press
   Enter or click it. Or load a saved group file. The second group is optional ("Second group
   (optional, to compare)"); with one group the button reads **Show what it gives**, with two it reads **Compare**.
2. Click the button. Each press reads the org again, so the result is current. While reading big
   groups the page shows "Step n of 6".

**One group on its own.** The page shows the group (name, description, status, active users, its
permission sets), one sentence with the totals, "Powerful access this group gives", and "What this group
gives": one box per area, and each count equals the rows the click shows. The lists have search,
narrowing, Powerful only, Show API names, sorting and the same export (report, CSV for Excel, saved
file). Tab settings set to Hidden are listed as Hidden and are not counted as given. "Compare with
another group" puts the cursor in the second box. A saved file loads on its own in the same way.

**Comes from.** Each line says which permission set inside the group gives it, for example
"Sales Core (Read, Edit), Sales Manager (Delete)"; rights are shown per set only when the sets differ.
If no readable set gives something the group has, it says "Could not tell which permission set gives
this" (the group's combined set is the truth, so nothing is guessed). If that part cannot be read, the rest
still works and one note says so. When more than three sets are listed, in a comparison and
in the one-group list alike (also when the sets give different rights), the cell lists three and "and 4 more" is a small button that
opens the whole list in that cell ("Show fewer" closes it). The "Could not tell which permission set gives ..." part is never
folded away. The search box does not look at Comes from, so a permission set's name does not match rows it gives (a permission set is found by its own name on What's inside). On a phone-width
screen (640 pixels or less) the one-group list shows Comes from under "what it allows" with its label, so no sideways scroll is needed. Saved files from earlier copies say once "Not recorded in this saved
file". The CSV files have their own "Comes from" columns at the end. The printed report for a comparison
leaves Comes from out; the report for one group includes it.

Two permission sets in one group with the same name are kept apart by their API names: only the repeated
name is written with it, for example "Sales (Sales_Core)" and "Sales (Sales_Extra)", in the lists, the "and N
more" count, the CSV files and the report. In a comparison, when a group has no Comes from (an older saved
file, or the read failed), a quiet line above the lists says which group and why, for example "Which
permission set gives each item is not recorded in the saved file of Sales Rep." (not on Summary or What's
inside); the Notes entry stays. In the one-group view a "Comes from" choice in the list's toolbar ("Any
permission set" and one entry per permission set, each with its number of rows in the open list) shows only
what that set gives, in every list (system and custom permissions, objects, fields, apps and other access,
tabs, and what muting removes; in What's inside also that set's own row). The choice stays when you switch
lists, "Clear filters" clears it, and "Showing n of m" and an empty list name it. The numbers on the tabs
and the "This list, as shown" file follow it. For objects and fields a row is kept when that set gives any of
the group's rights on it, and the row says which ones ("Sales Core gives: Read, Edit"; the file has a "Given
by ..." column). Items nobody could be named for are never matched. The choice is not offered when the group
has no Comes from.

**Custom permissions** are their own area (after System permissions), with the description the org gave
them. A custom permission muted by the group is listed under What's inside as "Custom permission".
"Einstein bot" items are named in Apps and other access. Checked read-only on 2026-12-11 in one
sandbox: the Einstein bot name read and the permission-set read behind Comes from matched separate queries, with no mismatch.
Not checked: a bot from a managed package (no namespace column is used), your own Chrome with a real click on the toolbar button (the toolbar path was checked in Playwright's Chromium against a sandbox on 2026-12-05) and the real print window.

The result starts with a sentence saying who has what, for example "Sales Rep has 3 things Sales
Manager doesn't. Sales Manager has 21 things Sales Rep doesn't." or "Sales Manager has everything
Sales Rep has, and 21 more." (or "Both groups have exactly the same access." when nothing differs at all; when neither group has extra but
some things are set up differently, "Both groups give the same access, but 2 things are set up differently.",
or, for a difference only in What's inside, "...but they are built from different permission sets or muting."). A muted line under it
says what is counted: system permissions, custom permissions, objects, fields, apps and other access, and tabs, not
permission sets. Under that:

- **What each group has extra:** a table with one row per area and one column per group. Each box
  says how many things only that group has (or has more of) and names the first four in plain words,
  for example "Account (Delete, View All)" or "Forecasts (shown by default)", then "and 12 more". Click
  a box to open that list, showing exactly those rows. The area column shows the totals ("5 vs 6"),
  "1 set up differently" for differences that are extra for neither group (a link to them), or
  "✓ Same in both". What's inside is the last two rows, set apart by a thick line, and neither is
  counted in the sentence above ("Not counted in the sentence above."): "Permission sets in the group"
  (the permission sets only that group has) and "Removed by muting". The five rows above add up to the
  numbers in that sentence. Removed by muting is not "extra": those people have less. Its box reads
  "5 removed" with the names, has no group colour, and says "Nothing only here" when a group has none;
  the row is left out when neither group has anything removed by muting. Items removed in both groups
  but differently show "set up differently". Each box opens the What's inside list with exactly its rows.
- **Powerful access that only one group has:** one block per group (powerful system permissions with a
  plain sentence on what each lets people do, "Change every record" and "See every record" for objects,
  with a link to those objects). It says so in one line when a group, or both, has none.
- **Export report** (the button under the sentence at the top): see "The report" below.
- **Notes** (folded away): anything the tool could not read, with what to do.

The tabs, one list each:

| Tab | Shows |
|---|---|
| Summary | org, name, API name, description, status, users assigned, permission sets in the group, muting permission set, and how many system permissions, objects, fields, apps and other access items, and tabs each group has. A row where the two groups differ is labelled: a count row says who has more ("Sales Manager has 5 more"); Org, Status and Muting permission set say **Different**; Name, API name and Description have no label. Search on this tab also matches the values of both groups (searching "sales" finds the Name row). A saved file with no status shows "Not recorded in the saved file" |
| System permissions | every system permission (Export Reports, View All Data…). Powerful ones are tagged, with a short sentence on what they allow |
| Objects | Read, Create, Edit, Delete, View All Fields, View All, Modify All per object |
| Fields | No access / Read / Edit per field, in one collapsible block per object |
| Apps and other access | apps, Visualforce pages, Apex classes, custom permissions, connected apps, named and external credentials, custom settings / metadata types, flows |
| Tab settings | shown, available (hidden by default) or hidden |
| What's inside | "Permission sets in each group" (with license, and the muting permission set too), and "Removed by muting" (what muting removes, by kind) |

Working with a list:
- **Show** picks the rows: All differences (the start), "<group> has extra", Same in both, or
  Everything, each with its count. On What's inside the two middle choices read "Only in <group>". The
  choice is kept when you switch tabs. The tint and bold type in a row show which group has extra; the
  Difference column says the same in words.
- Most lists have one more control: Fields by **Object**, Apps and other access and What's inside by
  **Type**, Objects by **Right** (Read ... Modify All). On What's inside the Type choices start with
  "All permission sets" and "All removed by muting". System permissions and Objects have **Powerful
  only**. Every number in these lists is the number of rows you get by choosing it, and Everything is never smaller than another Show choice. These start again when you switch tabs. Removed-by-muting rows are not tinted as "has extra".
- **Search all lists** works on every tab and is kept when you switch; while it has text, the number on
  each tab is how many rows match there. "Showing 12 of 340" and **Clear filters** appear when
  anything is narrowed.
- Click a column heading to sort (A to Z; click again for Z to A). Text ignores case, numbers sort by
  value, empty cells come last, and access columns sort from least to most access. The sort is
  remembered per list and is kept when you switch views or search.
- Search ignores punctuation ("Account › Annual" finds Account's Annual Revenue) and opens matching
  objects in Fields.
- "Show API names" prints the API name under every row. Labels are shown by default.
- The number on each tab is the number under All differences.

**Download** (above the list) has:
- "This list, as shown (CSV for Excel)": the current view, with Show, search, narrowing and sort applied
- "Save <group name> to a file": saves a group so you can load it later

**The report** (button **Export report**, under the sentence at the top) is for handing the answer to a
manager, an auditor or a colleague who cannot open the org and was not there. It is the whole comparison,
whatever filters are on below ("Covers all differences, whatever filters are on below."):
- "Print or save as PDF": opens your browser's print window with only the report (choose "Save as PDF" there). The suggested file name is the same as the other downloads. A report with more than 3,000 differences says so first, because it can take several seconds.
- "Web page file, to send or keep (.html)": one file that opens in any browser, with no internet needed, no script and no outside links (`compare_<A>_vs_<B>_<date>.html`).
- "All differences (CSV for Excel)": the whole comparison, differences only, without the Summary rows, so it has as many rows as the report's "All differences (n)" (it has a "Kind of item" column)
- "Everything (CSV for Excel)": the whole comparison

The report has, in order: the title and the two groups (API name, org and whether it is a sandbox, when it was read, users assigned, status; never the org address or Ids; "Loaded from a saved file" only for a side loaded from one); a red box "These results may be incomplete" with the full warnings (including one for each group that Salesforce has not finished updating), when there are any; the sentence and its explanation; "What each group has extra"; the powerful access only one group has (all of it, with the sentences); every difference, one section per area with the count in the heading, the Difference in words and the API name under each name (fields grouped by object, no cut at 2,000); the other notes; and "How to read this". It is on white paper with dark text whatever your browser's dark mode says, tables repeat their headings on each printed page, rows do not split across pages, a heading and its intro paragraph (never split) stay on the page where their table starts, and it fits A4 and Letter portrait. The two group colours are never the only sign.

**Compare across orgs (sandbox vs production).** Save a group to a file, then load that saved group
file on either side later, in another org or with no org at all. Items are matched by API name
(namespace included), never by Id. The file holds permission names, object and field API names and
counts. It holds no record data and no user names, but it does hold the org name and host, so treat
it like any other org export.

Files saved by an earlier copy of the extension still load, but they did not see the newest Salesforce permissions, so the results show a note: read that group again and save its file again. The same note appears when the two groups were read with different Salesforce versions. If the groups come from different orgs and the older one's org is on an older Salesforce release, the note stays until both orgs are on the same release. If this tool could not ask Salesforce which versions it offers, reload the page and read the group again.

**Net access, not the sum of the parts.** The result is what a user assigned to the group actually
gets: the component permission sets combined, minus the muting permission set.

**What muting removes.** "Removed by muting" lists an item only if it is muted, at least one
permission set in the group has it, and the group no longer has it. On a field, Read muted removes
Read and Edit; Edit muted removes Edit only. Saved group files from before this check still load;
their muted items are shown as "Removed by muting (not confirmed, older saved file)" because they
cannot say whether anything was removed.

Each muted item is named by what it is: "System permission", "Custom permission", "Object", "Field", "Tab", and for apps and
other access its own type ("App", "Apex class", "Visualforce page", "Connected app" and so on). A saved file that does not
record the type says "App or other access". The "No permissions were found for this group although it has permission sets"
warning appears only when the group gives nothing of any kind (system permissions, objects, fields, tabs, apps, Apex classes,
pages, custom permissions). On "Apps and other access" and "Custom permissions", a group that lacks an item only because muting
removed it says "Removed by muting" in small text next to the dash (also in the CSV and the report).

### User access summary and comparison

Type part of a name or username (words in any order) and pick the user from the list. Inactive
users are marked "Inactive". Add a second user under "Second user (optional, to compare)" to compare;
"Stop comparing" goes back to one user. It looks and works like the compare tool (cards, tabs,
"Only differences" / "Everything", "Show API names", search, Download).

**The same person in another org.** Choose "The same person in another org" above the boxes. The page lists the
other orgs that have a Salesforce tab open and logged in in this browser (several tabs of one org are one
choice; the org you opened the page from is left out; each is named by its org name and its My Domain host).
If there is none it says "Open the other org in another tab and log in, then click Refresh." Pick the org,
pick the person in each org (the second search starts with the first person's name), and you get the same
compare view with the two sides named by org, and the same CSV download (one file, with the org names in the
two columns). The other org is read live from its tab with that tab's login; nothing is saved, no file is
needed, and nothing is added to what the extension may access. A tab whose login cannot be found is skipped
quietly (the reason is under "Technical details"). Choosing the same org on both sides is refused.
Items are matched by API name (profile name, role, group and permission set names, license, public group and
queue, territory, call center, custom setting and field, configuration name), never by Id or label, so the same
thing in both orgs is found even when its Id differs. If the two orgs give it a different label (for example "Sales
Standard" in production and "Sales Standard User" in the sandbox), that is itself a difference to fix: the row says
"Named differently", counts in the totals, the cards and "Only differences", and shows both labels (a line "Called
“Sales Standard User” in Example Sandbox" under the item; in the CSV the Item column reads "Sales Standard (Example
Sandbox: Sales Standard User)"). A custom setting says which part differs, under its own column ("Setting called
“X” in Example Sandbox" under Setting, "Field called “Y” ..." under Field). The Profile and Role cards add "Named
differently in the two orgs". The status is shown in its own calm violet, apart from "Different". Labels are compared after trimming spaces; a change of letter case counts. If the item
also differs in another way the row stays "Different" and still shows both labels. Comparing two users in one org is
unchanged. A permission set is "Different" only when it is
reached differently (directly or through which group, judged by the group's API name). A custom setting only
appears when its value differs from that org's own default, so an item can show as only in one org when the
other org's default already has the same value. Not checked in a real Chrome yet: the tab list and login lookup of
the extension itself (only the dev server and demo were exercised).

| Area | What it shows |
|---|---|
| Profile | the profile and its user license |
| Role | the role |
| Call center | the call center the user is assigned to (read from the user's call center field, then the call center itself; "No call center" is a normal result, and the area says "not available" only if the org has no such field) |
| Permission set groups | groups assigned to the user; a muting permission set is shown as "Muting permission set: ..." |
| Permission sets | every permission set the user gets, and how: "Assigned directly", "Through group: ...", or both. Profile-owned sets and the summary sets Salesforce keeps for groups are left out |
| Permission set licenses | the permission set licenses assigned |
| Custom settings | hierarchy custom settings (the kind with values per user or profile, such as a "Bypass validation rules" box) where the user's value differs from the org default. Each row: setting and field, value for this user, where it comes from (this user, their profile, org default), org default. A count line says how many settings are affected, with plain notes for fields of special types that are not shown and for settings that could not be read (only if every setting fails does the area say "Not available"). In a compare, a setting that could not be read for one user is marked "Could not be read for <name>" and is not counted as a difference. The CSV carries these notes as "Note" rows. Salesforce's rule is applied field by field: user first, then profile, then org default, the first value that is not empty wins (an unchecked box counts as a value). In a compare, rows are matched by API name; a user with no row is at the org default. Values are shown as "Hidden (looks like a key)" on the page and in the CSV, so an exported file is safe to share, when the field's name or label looks like a key, token, secret, password or credential (or "private"), or when the WHOLE value looks like a key: one long random-looking token with no spaces (20 or more letters and digits that keep switching between capitals, small letters and digits the way a random key does; the characters + / = _ - may appear in it), a long hex string or UUID (32 or more hex digits), a JWT-like value (two or three parts joined by dots), or a web address or query string with a parameter named like a secret (for example `?token=...`, `&api_key=...`, `#access_token=...`) that has a value of 8 or more characters. Everything else stays visible: words and sentences, lists (`Step1/Step2/Step3`), names such as `CustomerSupportQueue2024`, file paths, emails, Ids, numbers and plain links, including links with `/v1/` or an Id. A random key sitting inside a link's path (for example `https://hooks.example.com/services/<key>`) is not hidden: that is the accepted cost of not hiding ordinary addresses. This is a best effort, not a guarantee: short keys, all-lowercase tokens and keys inside a longer text may still show, and a rare ordinary value (a short name that puts a digit after every word) may be hidden by mistake. This applies to the user's value and to the org default. In a compare, a field hidden for one user is hidden for the other too (equal values still say Same). A note says so. Checkboxes, numbers and dates are never hidden |
| Email and calendar (Einstein Activity Capture) | the user's configuration (by name), connection status in plain words (Connected, Waiting to connect, Starting up, Processing, Needs attention, Idle, Turned off, ...), the recommended action, whether contacts and events are synced, whether the terms were accepted, and whether the user is assigned "Directly" or "Through the profile X" (or both). A blank status reads "Not connected yet (no status)"; a user who is assigned but has no status row reads "Assigned, not connected yet". Only users whose status is Connected count as connected. In a compare, setups are matched by configuration name. The status's API name shows under "Show API names". If the org has no Einstein Activity Capture (or you cannot see it) the area says "Einstein Activity Capture is not turned on in this org, or you can't see it" and the rest of the page works |
| Public groups, Queues | direct membership only. Membership through roles or groups inside groups is not shown |
| Territories | the territories the user is assigned to |

With two users, each list card always shows how many items both users have, how many only the first
has and how many only the second has (for example "5 permission set groups both have", "0 only Ann
has", "1 only Bob has"), then "✓ Same in both" when nothing differs. Profile and role cards show the
actual value for each user. The tab numbers count differences only, and the list starts on "Only
differences". A permission set one user has directly and the other gets through a group is marked
"Different".
**Download** offers "This list, as shown (CSV for Excel)" and "Everything (CSV for Excel)". Nothing
about users is saved: there are no user files, because they hold usernames.

If an area cannot be read, only that area says so in plain words (for example "Territories are not
turned on in this org"), and the raw error goes under "Technical details" or "Notes". For removing
access use `sf-user-access-teardown`.

### Einstein Activity Capture (email and calendar)

Open **Einstein Activity Capture (email and calendar)** from the menu (its own tool; it used to be a panel on the User access page, which still shows one user's or two users' email and calendar connection). It does not need a user picked first. Under the heading the page says: "Also shows who is not connected, and who has access but is in no configuration. Takes a moment in a large org." Click **Read the users** (the button then reads **Read again**). The footer says "Read-only unless you turn on changes in Settings." In the demo, the help is a closed "Things to try in this demo" fold under the intro. Setup lists only the first 500 users of a configuration and has no export; this panel reads everything (paged, with a count of what has been read so far) and groups the users by configuration: one section per configuration with its name, the number of members, and a button "This configuration (CSV for Excel)". Columns: name, username, email, active, how assigned ("Directly" or "Through the profile X", or both), connection status in plain words, contacts synced and events synced. When a configuration is assigned to a profile, every user of that profile (active and inactive) is a member, once, even if the user is also assigned directly. A configuration whose name cannot be found reads "Unnamed configuration (Id 063...)" with the full Id, so you can match it on Setup's Configurations tab (which shows the Id). **Look at one configuration:** after the read, the **Configuration** choice next to Show lists "All configurations" (the default) and then each configuration by its shown name with its member count, for example "Sales EMEA (1,204)" (an unnamed one keeps "Unnamed configuration (Id 063...)"). Choose one and everything shown is for that configuration only: only its section is drawn, the summary line says which configuration it is for ("In the configuration “Sales EMEA”: ..."), the counts box counts it alone, a line above the list says what is shown (for example "Not connected in the configuration “Sales EMEA”: 37 of 1,204 users."), and **What is shown now (CSV for Excel)** and **Select everything shown** cover only it (the file name carries the configuration and the Show choice in plain words, for example `not_connected`). Show and the search still apply inside it, so "Sales EMEA" plus "Not connected" is the list of people in that configuration who are not connected, one download away. "Has access but is in no configuration" is not tied to a configuration, so with one configuration chosen that choice is switched off (it says "all configurations only"); if it was selected, the page goes back to Everyone and says why. The downloads "Everyone in every configuration" and "Users in no configuration" always mean everyone. **Read again** keeps the chosen configuration if it is still there, else goes back to All configurations. The read itself is the same (all rows, filtered in memory). The **Show** selector switches the lists: Everyone, Not connected, Inactive users still assigned (a clean-up list), Connected but nothing synced yet (status Connected, and both contacts and events are known to be not synced; a blank answer is unknown and is not flagged), and "Has access but is in no configuration". The last one lists active users who have the permission "Use Einstein Activity Capture" or "Use Einstein Activity Capture Standard" (from their permission sets, profile or permission set groups) and are in no configuration, directly or through a profile; if one of the two permissions does not exist in the org the other is used, and if neither can be read a plain note says so and the rest still works. The search box (name, username, email, configuration, status; every word must match) and "Show API names" apply to all lists. At the top: users connected and not connected, how many inactive users are still assigned, how many are connected with nothing synced, and how many have access but are in no configuration; counts by configuration and by status are folded below. **Download** gives Everyone in every configuration, What is shown now, and Users in no configuration, as CSV for Excel. The summary counts people, not rows: a user in two configurations counts once, and is connected if any of their rows is Connected. A configuration with no users is not shown: Salesforce does not let the extension read the list of configurations (no such object was found in a real sandbox through REST, Tooling or Metadata), so Setup > Einstein Activity Capture > Configurations lists them all, with their Id; the panel says so. For one user with no setup the area reads "Not in any Einstein Activity Capture configuration." Only ACTIVE counts as connected, so a user whose status is Idle also appears under "not connected". Each configuration shows its first 200 members and a "Show 200 more" button so a large org does not freeze the page; the downloads always have everyone.

**Prepare a change: add, move or remove users (issue #42).** By itself this part of the panel does not change your org. It builds the text of an Einstein Activity Capture change, and you load it yourself, with Salesforce Inspector (Data Import) or Data Loader. Open "Prepare a change" in the panel after "Read the users".
- *Pick users:* tick boxes on the member rows (one row is one user in one configuration), "Select all N shown" on each section, "Select everything shown" for the current Show filter, a pasted list of usernames or emails (one per line or separated by commas; looked up read-only on User, in batches; names that match nobody are listed, and an email that is on several users picks nobody), or the "Has access but is in no configuration" list. Your picks stay when you change the Show filter. A new "Read the users" clears them.
- *Pick the change:* **Add to** (insert `AssignedId`, `ConfigurationId` on `UserEmailCalendarSync`), **Move to** or **Remove from its configuration**. Add and Move need a target configuration: choose a known one, or type an Id (063 plus 12 or 15 letters or digits, 15 or 18 characters in all) for a configuration that has no users yet. Copy the Id from Setup > Einstein Activity Capture > Configurations. The page says so next to the box.
- *How Remove works.* Every `UserEmailCalendarSync` row has the placeholder Id `000000000000000AAA` in real orgs, so those rows cannot be updated or deleted by Id, and Data Loader cannot remove a user from a configuration that way. A user leaves their configuration when their Einstein Activity Capture permission is removed (seen in a developer org, in a configuration of 2 users). So Remove reads each picked user's permission assignments that grant it (`PermissionSetAssignment` where the permission set has "Use Einstein Activity Capture" or "... Standard"; read only; one permission field is enough if the other does not exist in the org) and builds a Delete of those assignments: Inspector Action **Delete**, Object **PermissionSetAssignment**, one column `Id`. Per user:
  - every granting assignment can be deleted (none is owned by a profile): they are listed, and the preview says that a user with more than one loses access only when all are deleted;
  - one of them comes from their profile: the user is skipped ("Their profile gives them Einstein Activity Capture ... change it on the profile, or the user's profile, in Setup"), and none of their assignments is listed;
  - none found: skipped ("No Einstein Activity Capture permission was found ... it may already be removed; click Read again");
  - a user in a configuration only through a profile's assignment is skipped (change it in Setup > Einstein Activity Capture > Configurations), and so is a user who is directly in more than one configuration, because removing the permission takes them out of all of them.
  Inactive users can be removed (but not moved: they could not be added to the new configuration). A permission set group's assignment is named by the group's label.
- *Move* is three steps, each with its own copy and download buttons and its own Inspector steps: (1) the Remove text above, (2) give the permission back (Insert on `PermissionSetAssignment`, in one table for permission sets, `AssigneeId, PermissionSetId`, and one for groups, `AssigneeId, PermissionSetGroupId`, so no cell is blank), (3) Add to the target configuration (`AssignedId, ConfigurationId`). Load each step only after the one before has finished, and click "Read again" after step 1 to check that they left the old configuration. Giving the permission back does not put them back in the configuration by itself; step 3 does. Move no longer updates `UserEmailCalendarSync` rows by Id.
- *Preview first.* Nothing is built until the preview is shown: counts of users and of assignments to delete, the names, every permission set and group involved with how many picked users it affects and a warning for each (deleting the assignment takes away everything else in that permission set or group from those users, not only Einstein Activity Capture), and what is skipped and why. Add skips users already in the target, inactive users, users who are already directly in another configuration (use Move) and users who are in only through a profile. Move also skips users already in the target and inactive users. Pasted names that match nobody are listed. The same user picked twice is listed once ("N picks were the same assignment and are listed once"). Move and Remove show "This changes who captures email and calendar activity. Check the preview first." and a note that it was tried once in a developer org with the Standard permission, not yet with the paid permission or in a configuration of more than 500 users.
- *Sets that need care.* If a user gets Einstein Activity Capture from a permission set that needs activation in each session, the preview says so on that user and in the steps (giving it back later does not turn it on by itself). Standard sets and sets that come with a permission set license get a note under the set and one line in each step. Nothing is skipped. We have not verified what deleting or giving back these does in a real org. If the org does not let us check this, the preview and each step say so once, so a missing note is not an all-clear.
- *Output:* "Copy for Salesforce Inspector" (tab-separated, API field names as the first line: Excel paste format; if the browser refuses to copy, the text shows in a box with "Select all and copy") and "Download CSV (Data Loader)", for every table. The output holds only API names and Ids, never names, usernames or emails.
- *Files:* the Data Loader CSV has no byte order mark, so the first header is read as `Id`, not `﻿Id`.
- *Undo of a Remove,* two steps in this order: (a) give the permission back (Insert on `PermissionSetAssignment`: one table for sets, one for groups), then (b) put them back in the configuration (the Add text, `AssignedId, ConfigurationId`, to their original configuration). Giving the permission back does not put them back in the configuration by itself. A Move is undone by Move with the old configuration as the target. An add cannot be undone this way: read again and use Remove.
- *Steps shown on the page:* Salesforce Inspector, Data Import; Action: Insert or Delete; Object: `PermissionSetAssignment` or `UserEmailCalendarSync`; Format: Excel; paste; Import; then click "Read again" to check the result. The menu words are how Salesforce Inspector names them as far as we know; we have not checked them in a real Inspector.
**Add these people from here (issue #138; not tried in a real org yet).** Under the Add list, next to "Copy for Salesforce Inspector" and "Download CSV (Data Loader)" (both stay), there is a button **Add these people from here**. Move and Remove stay as text only: they need deletes, which this extension never does.
- *When it shows.* Only while **Allow changes to Salesforce** is on in Settings (with it off, one quiet line says so, with a link to Settings), and only when your Salesforce permissions allow creating these rows (the object's field settings are read; if not, the page says you cannot). The sentence "Not tried in a real org yet. Add one person first and check in Setup." stands at the button.
- *What adding means,* said before the preview: these people's email and calendar may start to be captured and shared as the configuration says, they may have to connect their account, and it cannot be undone from here (Remove is the other way, with its limits).
- *The preview* is the shared change panel: who is added (name, username and active, read from the Ids by the save code itself, never taken from this page), the configuration, the count, and a typed confirmation (the number, and the org's name outside a sandbox). Right before the preview, and again right before sending, the users and every assignment (read in pages, never with a WHERE or COUNT() on that object) are read: a user already in the configuration is "nothing to do", one in another configuration is not added (use Move), an inactive or unreadable one is left out with the reason, and anyone who changed in between is not sent.
- *At most 200 people per save* (one request). More than that goes in parts of 200: the page says so and which part this is; after each part the lists are read again and a new preview is made for the rest. Each part's results list only its own people; the download of the last part holds all parts, each person once, with a Part column.
- *Nobody twice by accident.* People a save was sent for in this visit (accepted but not shown in the configuration, or the answer was lost) are not offered again in the Add list, because they may be in it already. After Read again they can be offered again, only after ticking "Yes, add these people again: they may be added twice". People Salesforce refused are offered again normally, unless the lists read after the save show them in the configuration (then they are in it, and not offered).
- *A typed configuration Id* is not taken on trust. An 18 character Id must end in the three characters its first fifteen give. The Add part and the preview say whether anybody is in a configuration with that Id now; if nobody is, this page cannot check that the configuration exists, shows the Id in groups of five to compare with Setup, and asks for a tick that it was compared before a preview is made.
- *Reads must be whole.* A read that stops early, has no list of records, has a total that does not match the rows, repeats a next address or runs past 50 pages (the reads for the preview and the save) counts as "could not be read": nothing is prepared and nothing is sent. The page's own lists stop at 500 pages (about a million rows) and say so the same way. The same goes for an assignment row that names no user or no configuration. An expired login during the save is said as that (nothing was added), not as a refusal. This holds for every list this page reads, not only the assignments: the users' names, the profile names, the users of each profile, who has access, the names of pasted users and the permission assignments of Remove and Move are whole or an error. If a list that only adds names, profile names, a profile's users or the users with access could not be read whole, the page says which part it was and what is therefore missing or unsure (a warning under the counts and again in every preview), never shows a list of the users in no configuration that might be short, and the other lists stay usable. When the users of a profile that is assigned to a configuration could not be read, people who are in a configuration only through that profile would be listed under "in no configuration" by mistake, so that list is not drawn (its place says why), and every count that the gap makes unsure says "at least" (the headline, the scope line, the configuration's member count and its entry in the Configuration choice, the counts by configuration and by status) and names the profile; a note beside the Download menu and one beside that configuration's file say the files are not the whole list (the files' columns do not change). If the lists of who is in which configuration could not be read whole, nothing is shown. If only the connection statuses could not be read, the lists show, but the headline, the "not connected" counts and the counts by status are left out (everybody would look "not connected"). The other pages that read the same data keep their own, plainer reading.
- *What was sent:* one request that creates rows with exactly `AssignedId` (a user's Id, 005, never a profile) and `ConfigurationId` (063), the same configuration for every row, nobody twice. Nothing else on this object can be changed through the extension (no update, no `ExternalId`, no delete).
- *Results per person,* in plain words: added, already in it (also "through a profile"), in another configuration (a person who is only through a profile gets their own words: the profile's assignment is changed in Setup, Move cannot do it), refused (with Salesforce's own message), inactive, accepted but not in the configuration, answer lost, not sent. A download has them all, each with the person's User Id (also the people the page left out before sending). Salesforce's "success" only means it accepted the request: after the save the assignments are read again, and only who is then really in the configuration counts as **added**. The page's own lists are read again too, so they show the new state. A person Salesforce answered that it refused, but who is in the configuration in that new reading, is listed as "Refused, but in the configuration now" ("we cannot say whether this save did it"), in the list, the summary and the download, never as added; the same for a person whose login had ended or who was not sent. If the configuration could not be read again, the page says it cannot say whether such a person is in it. After a save the focus goes to the result heading, which carries the summary sentence with it (`aria-describedby`), so a screen reader says it once.
- *A second press never adds twice:* a preview can be saved once; changing the picks, the configuration, the kind of change, pulling the data again or turning the switch off drops an unused preview; people a save was sent for are not offered again until you pull the data again.
- *People without Einstein Activity Capture access.* Salesforce's own Setup offers only people who have access, so this page does the same: whoever is not in the list of people with access (read with the other lists, compared by the first 15 characters of the Id) is left out of the Add list by default, whatever is built from it (the button, the count, the copied text, the download). They are named in the preview with the reason and the number ("No Einstein Activity Capture access: give them the permission first, then add them"); Inactive, already in it and in another configuration keep their own reasons, which come first. One tick, "Add these N people anyway", brings them in; next to it the page says what is known (it read who has access, and they are not on the list) and what is not (whether it read the access right in your org, and what Salesforce does with someone added without access: nobody has seen that). The tick is off again whenever the picks, the configuration or the data change (it stays through the parts of one save of more than 200). People brought in this way are marked in the preview (also in the confirmation table), in the results and in the download: "Added, but no access found", and the summary counts them apart from people added who have access. If the list of people with access could not be read, or not completely, nobody is left out because of it, and the Add part and the preview say so and where to check (Setup, the person's Permission Set Assignments). Above the confirmation panel one sentence gives how many of the people about to be added have no access found ("2 of them have no Einstein Activity Capture access as far as this page can tell"); the panel marks them row by row. Move and Remove do not look at access. Demo: three made-up people have no access (see the demo's list).
- *The result box* (`#eacAddDone`) says what was true at the save, so it never outlives that: when you pull the data again, pick other people, another configuration or another kind of change, it is taken away. If you have not downloaded the results yet, one line stays instead ("Results of the save at 14:32. They say what was true then, not necessarily now.") with the download; once downloaded, the next such change removes it too. The read right after a save, the next part of 200 and switching Allow changes off leave it as it is. A new save replaces the line. The progress line ("Reading... N users with access") is cleared when that read ends, also when it fails.
- *Not tried in a real org.* The page's own save has still not been tried. A plain API insert of the same two fields in a developer org (#93) answered success with no Id. So these have not been seen answering from the page: which Id Salesforce returns for such a create (every row read back has the placeholder Id `000000000000000AAA`), what it says for a user already in this or another configuration, for a person without permission, or for a configuration of more than 500 users. The page and the code assume none of it; they read again afterwards. Tested offline with a made-up org and in the demo only.
- *Demo:* `?demo=1&changes=1` (dev server `--no-org`) has made-up people for each result (a success with the placeholder Id, a success that does not show up, a refusal, a lost answer, someone who moves between the preview and the save, inactive, already in it, in another configuration); the page lists them. The dev server with `--allow-changes` forwards exactly this create (type, two fields, prefixes, at most 200, one configuration) and still refuses every org that is not a Developer Edition.
- Tried live (issue #93, 2026-12-13, a Developer Edition org, Standard Einstein Activity Capture permission, `PermissionsStdAutomaticActivityCapture`, one user through a permission set and one through a permission set group): the page's own Move and Remove load text was loaded as written through the API, and the org was read after each step and again 2 minutes later. The permission query found exactly the right assignment for each user. Deleting the assignment worked for a set and for a group. Giving a group back needs only `PermissionSetGroupId` (no `PermissionSetId`). Removing the permission took the user out of their configuration (2 users) at once. Giving the permission back did not put the user back in a configuration. Move steps 1 to 3 and the Remove undo steps worked. Not tried: the paid permission `PermissionsAutomaticActivityCapture`, configurations of more than 500 users, permissions from a profile, session-activation sets, sets tied to a permission set license, the page's own Add save, and a real Salesforce Inspector or Data Loader.

### Why can a user see this record?

Open a record (Lightning or Classic), click the icon and choose **Why can a user see this record?**
The page shows the record (kind, name, owner and the org-wide default in plain words) under "1. Choose the record". To look at a
different record, click "Use a different record" to show the box, then paste its link or Id and press Enter or click "Use this record"
(clicking **Find out why** loads a record still in the box first). Under "2. Choose who to look at" type a name in
"User" and, to compare, in "Second user (optional, to compare)", then click **Find out why**.

- The sentence at the top ("Alice Smith can edit this record. Bob Jones can't see this record.")
  comes only from Salesforce's own answer for that user and record (`UserRecordAccess`).
- Under each user is every route we found that gives access, as a short chain of steps, for
  example "Shared by a sharing rule with public group 'EMEA Sales' -> 'EMEA Sales' includes public
  group 'UK Sales' -> 'UK Sales' includes role 'UK Manager' and the roles below it -> the user's role
  is below 'UK Manager'". Each route says what access it gives (view, edit, full), and says when the
  user's object permissions limit it. Like Salesforce, full access to a record needs Read, Edit and
  Delete on the object (or Modify All); Read and Edit without Delete is "edit", Read alone is "view".
  Territories that share a name are told apart by where they sit, for example "EM (under EMEA Region)".
- Where Salesforce's own View Sharing Hierarchy page words the reason, a small grey tag such as
  "Salesforce: Manager of Territory Member" sits next to the route (and is in the copied text), so the two pages
  can be compared. Our wording stays as it is. Tags are shown only for reasons checked on that page
  ("Manager of Territory Member", "Manager of Group Member", "Manager of User", "Manager of Queue Member"); other routes have no tag.
- When you explain the same record again on the page, who it is shared with, and its sharing and restriction rules, are not
  read again. The results then say so in one small line ("Not everything here was read just now. Who this record is shared
  with, and the sharing and restriction rules, may date from 14:32, and the role and territory lists may be older.
  Read it again"). "Read it again"
  reads afresh everything the page had kept, roles and territories and the record itself included. Choosing a record reads
  its facts and rules again.
- The answer shown is for the record and users on screen. Choosing another record, or another user, or removing one, takes
  the result away; while a user box holds typed text that is not the chosen user, the result is hidden and **Find out why**
  says to choose from the list.
- With two users, "Why the difference" lists, for each route the user with more access has, what the
  other user is missing and what would change it.
- If a user's group memberships, territory assignments, profile and permission sets or child records could not be read (or the
  org's role or territory list), the page says so on that user's card and never says "is not in the group" from it. In "Why the
  difference" those routes have their own heading, "Routes X has that could not be checked for Y".
- A permission set or permission set group whose assignment has expired, was revoked or is not active, or that only counts while it is
  activated in a session, is not counted. If it would have given something on the object, the card says so (and "Why the
  difference" names it instead of saying the user has no View All or Modify All), for example
  "Permission set 'X' would give View All on Accounts only while it is activated in a session, so it was not counted." Salesforce normally
  hides an expired assignment from the page, so it is simply not counted and no line is shown; the "expired on ..." line shows only when
  Salesforce still returns the assignment. A session-based permission set group is recognised by its own combined permission
  set, which Salesforce marks as session-based, and it is named as a group (seen live in a developer org, 2026-12-29). An assignment
  that Salesforce marks as revoked was not seen in a real org.
- **Shared with** lists who the record is shared with, whoever you picked: the owner, the org-wide default when it gives everyone
  something, and each share, with the type (user, public group, role, territory, queue), the access (View, Edit, Full access) and
  why (owner, shared manually, account team, the sharing rule by name when only one fits). For a Case, Opportunity or Contact, what
  comes through its account is listed apart. Inactive users are marked when Salesforce gave that. The first 50 rows show; "Show all" shows
  the rest (the copied text has the first 50 and says how many more there are). It is not a list of everyone who can see the record:
  members of groups, roles and territories are not named, and people above them in the role hierarchy or with View All or
  Modify All can also get in. When part of it could not be read, the list says it is not complete.
- If the routes we found do not match Salesforce's answer (access but no route, or a route but no
  access, or a different level), the page says so and lists likely reasons. It never presents a guess
  as the reason.
- "Copy explanation" copies the result as plain text for a ticket. Notes (folded) list what was not
  checked; raw errors are under "Technical details".
- If the record follows its parent (Controlled by Parent), the page names the parent, shows each
  user's access on it, and offers "Explain the parent record" (the chosen users stay selected). Seeing the parent is a route only
  when Salesforce says the user can see the record. Tasks and events also point to the person
  (contact or lead) they are about: a user who can see the related account but not that contact
  can still be refused (seen in a sandbox). The page then says the parent condition is met but not
  enough, and names the unseen person as the likely reason, or says it could not tell.
- "Why the difference" only says a user lacks a route after checking that user's own facts
  (territories, groups, share rows, owner). A route both users reach is compared by level, not listed
  as missing. When the user with more access reaches the record through the other user (a share to
  them, or because they own it), the page says the first user is above them instead of listing it as
  missing. A team route that only repeats the owner is shown once, as the owner route.

- **Cases, Opportunities and Contacts: access through the account.** When the record has an account, the page also
  reads who the account is shared with (sharing rules, manual shares, the account team, territories) and
  who owns it, and shows the routes that give access to the account's cases, opportunities or contacts, in plain
  steps such as "The case belongs to account 'X' → the account is shared by a sharing rule with public
  group 'G', which gives view access to the account's cases → Jason is in 'G' through group 'H'". It also
  shows people above the account owner or an account team member in the role hierarchy. If the account
  gives no access to those records, there is no route. A contact whose org-wide default is Controlled by Parent gets no account routes: its access follows the account itself, as shown by the parent. Salesforce's own View Sharing
  Hierarchy page may list more reasons for a user than this page does.

Restriction rules and scoping rules: the page reads the active ones on the record's object and names them for each user. A
restriction rule that applies to the user and whose filter leaves the record out is worded by its criteria ("should hide"; the page
only reads the rule, nobody checked by logging in as the user), with its criteria as Salesforce stores them. When Salesforce already says the
user cannot see the record, such a rule "would also hide" it and is not offered as the reason; a rule that applies but lets the record through, or does not apply to the
user, is said so. Scoping rules are shown as changing what the user sees by default in list views and searches, never as taking access
away. Rules with criteria too complex to check (parentheses, IN, dates, fields through a relationship) are shown as "may hide it". An
object with no active rules says so; if the rules could not be read the page says that instead of "none". Salesforce's own answer at
the top may not include restriction rules (in a test it still said "can view" for a user a rule should hide), so when it says "can view" the
headline says so in the same sentence ("Salesforce says M can view this record, but restriction rule 'X' should hide it from them."). With two
users, a rule that hides the record for one and not the other shows in "Why the difference" (short form), and the headline does not say
"They have the same access" but that Salesforce gives them the same access and the rule should hide it from one only. A text compared
with a number in a rule is "could not be checked" (may hide). When a checked value is the Id of a user or group the page knows, its name
is shown ("OwnerId is 'Maria Keller'"); the rule's own text stays as written.

**Which sharing rule?** Salesforce's share row says only "Sharing Rule", not which one. The page now finds it. For a
route through a sharing rule it reads the object's sharing rules, matches the ones that share with that role, group or
territory at that access level, and checks the record against the rule's "shared from" side: for an owner rule whether
the record's owner (for a Case, Opportunity or Contact reached through its account, the account's owner) is in the role,
the role and the roles below it, or the public group; for a criteria rule whether the record's own field values meet the
criteria (equals, not equal, less than, greater than, at most, at least, contains, does not contain, starts with, includes,
excludes, with "1 AND (2 OR 3)" style filters). One rule that fits is named: "Shared by sharing rule 'UK Service to EMEA
Sales': records owned by role 'UK Service' and the roles below it are shared with role 'EMEA Sales' and the roles below it
(Read/Write)", then a line saying the owner matches (or does not, or could not be checked), then the usual steps of how the
user reaches that role or group. Several that fit are all listed ("one of these 2 rules"). None that fits keeps the old
wording, says "no matching rule found" and, on its own line, why and where to look in Setup > Sharing Settings. A rule to the
same group at another access level is listed too, never hidden. When several rules fit, none fits, or the one rule that fits says the record does not match, one more line says "The rule or the record may have changed since this share was made, or Salesforce may still be updating its shares." (once per route, also in the copied text; never on a clean single match or a "may match"). On those same outcomes the page also looks in the Setup Audit Trail (last 24 hours, one read) for a sharing recalculation that started and has no finish yet. If it finds one, that line is replaced by a specific one, for example "Salesforce started recalculating sharing rules for Account at 14:05 today and the Setup Audit Trail shows no finish yet, so its shares may still be catching up." Only recalculations for this record's object (or the account's), including its rules (also a rule that was deleted or renamed), or for the sharing rules the page looked at count. When the page cannot tell which one an entry is for, it still shows the line and says it could not tell. If the Audit Trail cannot be read, the old line stays and a note says so. Rules store picklist values by label and record types by name,
and territories as "model.territory"; the page maps these through the object's field list and says "does not match" only when
it is certain, otherwise "may match". Anything that cannot be
worked out (a date compared by size, a territory owner, a group inside a group) is "may match" or "not
checked", never stated as fact. This works for the record's own sharing rows and for the account's rows.
The rules come from Salesforce's Metadata API, read only (type SharingRules; it changes nothing). This is the one request
the extension makes that is not a plain GET: it is a fixed SOAP `readMetadata` request, only for allow-listed types, and only
when the record or its account has a sharing-rule row. It needs a permission an admin usually has ("Modify Metadata Through
Metadata API Functions" or "Modify All Data", plus API access; not checked for every permission set). Without it the page
works as before, shows "a sharing rule" and a note "Sharing rules for Account could not be read (...)". Rules are kept in page
memory only, with the record's facts. Seen live in a developer org (2026-12-14) and right: owner rules shared from a role, a role and its subordinates or a public
group, to a role or group; criteria rules with not equal, less than, greater than and starts with, contains, and filters like
"1 AND 2", "1 OR 2" and "1 AND (2 OR 3)"; a criteria rule shared to a territory and the territories below it; the role-above
route for Cases; and a user without Metadata API rights, who gets the note and "a sharing rule". Cannot exist: the `includes`
operator (Salesforce refuses any sharing rule on a multi-select picklist field) and owner rules from a territory (refused in an
org with Enterprise Territory Management). Guest user sharing rules (RowCause `GuestRule`) are explained like criteria rules: the site's guest user's route names the rule
and says whether the record matches its criteria. A rule field you cannot read is named ("You cannot read the field ..."), and a blank
number does not meet a "less than" or "greater than" rule. Capitals count when a rule compares a text or text area field: "east" does
not equal "East", and "contains", "does not contain" and "starts with" mind capitals too (seen in a real org for a text field; for a text
area field Salesforce Help says so). A value in double quotes is one value, also with a comma in it.

Not covered, and the page does not say it cannot exist: Experience Cloud sharing sets.

Routes it looks for: no Read on the object at all (then nothing else matters, but never when
Salesforce says the user can see the record, and not for Task and Event, which have no object
permissions); owner; owner is a queue the user is in (also through groups inside groups), or the
user's role is above the role of a queue member; a role above the owner's role; sharing
rows (manual, sharing rule, account/opportunity/case team, territory, implicit, Apex reasons) given
to the user, to a public group (nested, loops are safe), role, role and subordinates, territory,
territory and subordinates, queue, or all internal users, and to someone below the user in the role
hierarchy; a share to a public group that "grants access using hierarchies" (members found down
through groups inside groups, role groups and territory groups, up to 3000 members, then the page
says it stopped), where the user's role is above a member's role; a share to a territory (and, for Cases and Opportunities,
the account's share to a territory) reached by a user assigned to a territory above it, or by a user whose role is
above the role of someone assigned to that territory, to any territory above it (and, for "and below" shares, to
territories under it), so an empty territory under a populated one still has managers ("Manager of Territory Member" in Salesforce's View Sharing
Hierarchy page); the record's territories against the user's territories, one route for each territory the user is
in or above (Accounts); child records the
user owns (Accounts); the org-wide default; the parent record; "View All" / "Modify All" on the
object; "View All Data" / "Modify All Data" (also on tasks and events). If the record's sharing table cannot be read (anything
but Salesforce saying there is no such table), the page says manual shares, sharing rules and teams from it were not checked.

A read that fails for a passing reason (the connection drops, or Salesforce answers 500, 502, 503, 504 or
"server unavailable") is tried again up to twice, after 0.3 and 1 second. An expired session, a bad request, no
permission and query errors are not tried again. Only reads are repeated, so nothing changes in the org.

Not checked (also listed in the page's Notes): Experience Cloud
sharing sets and field-level access (when the sharing rules could not be read, also which sharing rule gave access:
Salesforce's share row does not name it, so the page says "a sharing rule"). Manager groups are not checked. The headline follows what the
user can actually do (view, edit, full); when sharing gives more than that (for example all access but
only View in the object permissions) the page says so in one line. An inactive user gets no answer from
Salesforce; the page says so and shows the routes as "would give". For a custom object the "Grant Access Using Hierarchies" setting cannot be read; it is
assumed to be on.

## What has been tested

The offline tests cover the compare logic, the query and session handling, and the saved-file shape
against faked API responses. Everything below was read-only.

Compare profiles, permission sets or groups:
- A Developer Edition org with 22 groups. For every group, the aggregate permission set's object
  permissions matched its component permission sets. Spot-checked rows matched Setup. A compare of
  two groups takes about 4 seconds.
- A customer sandbox (Nov 2026) with 120 groups and 66 muting permission sets. Two groups had about
  2,000 field permissions, 120 objects and 340 apps/pages/code items each, both with muting sets;
  another pair had about 1,000 objects.
  - Field rows (Read/Edit), object rows, system permissions, tabs, the names of Apex classes,
    Visualforce pages, apps, custom permissions, connected apps, custom metadata and external
    credential principals, the component lists and the user counts matched independent SOQL, line
    by line.
  - What a muting permission set removes was checked item by item: the aggregate equals the
    components minus the effective mutes, for fields, objects, system permissions and tabs. One
    Salesforce quirk showed up (a muted object Edit that stayed in the aggregate); the tool does
    not report that as removed by muting.
  - Timing: about 4 to 5 seconds per large group, about 10 to 15 seconds to compare two large groups.

User access summary and comparison:
- A Developer Edition org (search, permission sets, licenses and compare worked; territories are off
  there and are handled) and a large sandbox with about 6,000 users. On the sandbox, a user with 3
  permission set groups, 18 permission sets (9 only through groups), 11 licenses, 3 public groups,
  24 queues and 1 territory matched the org line by line, including a muting permission set, and a
  compare of two users worked.

Why can a user see this record?:
- Read-only checks on a sandbox (the "Why can a user see this record?" fixes): a manager reaching an
  account through public groups that include managers, a manager over a queue-owned case, an
  activity (Task) with no object permission rows, and an account with all access but view-only object
  permissions, each now explained and agreeing with Salesforce's answer.
- The account rules (Cases and Opportunities) were checked by read-only queries on a sandbox against
  Salesforce's own access answer (UserRecordAccess) on a case and two opportunities.
- Manager of a territory member (read-only queries on a sandbox, against Salesforce's View Sharing Hierarchy
  page and UserRecordAccess): a user assigned to a territory above a territory the record's account is shared
  with, whose role was not above anyone in it, can edit an opportunity, while a user with the same role and profile
  and no territory cannot. Users with no territory at all, whose role is above people assigned to the territories
  an account is shared with, are listed by Salesforce as "Manager of Territory Member". Both are now routes. The
  "and below" territory groups are assumed to work the same way upward (not tested on its own).
- Offline tests: the route reasoning (owner, queue owner, role hierarchy, manual share, sharing
  rule to nested groups with loops, role and territory groups, team, org-wide default, parent, View
  All, no object Read), the mismatch with Salesforce's answer both ways, the two-user difference, the
  plain-text export, the record Id from Lightning, Classic and console addresses, and the reads against
  a faked org. The demo page was checked in Chrome (`?demo=1`, one and two users).
- Seen live in a developer org (2026-12-14): the RowCauses Owner, Rule, ImplicitParent, Territory2AssociationManual and GuestRule.
- NOT checked against a live org: the real field names of the share tables, how `PermissionSetAssignment` lists permission set
  group components, and the group queries on a large org. The sandbox checks above covered only the fixes listed there.

Search the Setup Audit Trail:
- The facts the page is built on were checked read-only in three real orgs: which fields exist, that only `CreatedDate`, `CreatedById`, `Action`, `DelegateUser` and `ResponsibleNamespacePrefix` may be in a WHERE (`Section` and `Display` are refused), that `ORDER BY CreatedDate DESC, Id DESC` works and that `nextRecordsUrl` ends in `-<offset>`.
- Offline tests: the query text with the type conditions, local-day bounds across a daylight-saving change, the reader (pages out of order, a missing or short page, retry, a final failure, Stop and Keep searching with several changes in one second, the one-page-at-a-time fallback, the 1,000,000 limit), the plain names table, the search words, the pick lists and counts, the sliced filtering (also with 650,000 changes), the honest wording in every status and the banned-word scan. The demo page was checked in Chrome (`?demo=1`).
- The reader (the whole period, six pages at a time) was checked read-only in two large sandboxes on 2026-12-10: 644,564 changes in 70 seconds and 254,133 in 26 seconds with one press, the counts equal to `SELECT COUNT()`; the type Flows gave 13,199 and 3,707 changes in 2 to 3 seconds; Stop followed by Keep searching gave the same list as one straight search. The plain names come from the real texts in two orgs.
- Not checked: a real click on the Salesforce Capability Pack button in your own Chrome (the toolbar path was checked in Playwright's Chromium against a sandbox on 2026-12-05), Excel itself, a live person search (made to them, both), the 1,000,000 limit in a real org.

Not tested:
- Issue #226 (the "Removed by muting" hint): that an item never given shows no hint was not checked live (covered offline).
  The rest of #226 was checked live in a developer org on 2026-12-14.
- Your own Chrome with a real click on the Salesforce Capability Pack button. The toolbar path was checked in
  Playwright's Chromium against a sandbox on 2026-12-05 (opened by script, not a mouse click).
- Opening the CSV in Excel.

Before relying on those, compare two groups you know well and check a few rows against Setup.

---

# For developers

## How it reads the org

All requests go from the extension page straight to `https://<your org>/services/data/v<version>/`. The shared default is v67.0 (one tested version for every org, one release behind the newest). Compare profiles, permission sets or groups and Where does a user get this permission? first read `/services/data/` and use the org's newest version (even if it is older than v67.0, so an org on an older release is not asked for a version it lacks), because permissions that only newer versions have (many system permissions, and View All Fields on objects) are missing at an older one; if that list cannot be read they stay at v67.0 and the result carries a note.
Nothing is sent anywhere else. Everything is a read (`SELECT`, describe, `COUNT()`); nothing writes.

The permissions of a group come from its aggregate permission set (`PermissionSet` with
`Type = 'Group'`). Salesforce keeps that record as the component permission sets combined, minus the
muting permission set. It is only current when the group's Status is `Updated`. A muting permission
set can list things no permission set in the group gives, and Salesforce does not always apply a
mute to the aggregate, hence the "Removed by muting" check above. Per group it runs about 25 to 30 queries:

| Read | Query |
|---|---|
| Group | `PermissionSetGroup`, its aggregate `PermissionSet` (`PermissionSetGroupId`) |
| Contents | `PermissionSetGroupComponent`, then `PermissionSet` / `MutingPermissionSet`, license names |
| System permissions | every boolean `Permissions*` field of `PermissionSet` (from describe), in chunks |
| Objects / fields | `ObjectPermissions`, `FieldPermissions` where `ParentId` = aggregate permission set |
| Field labels | `FieldDefinition` (real field labels), one query per 20 objects, at most 3 at a time. Labels are the ones Setup shows, which can occasionally differ from the label in a page layout or describe (for example a standard field renamed in one place). Fields the reading user cannot see keep a name made from the API name. If the query fails, labels are made from API names and the notes say so |
| Setup access | `SetupEntityAccess`, then the named object per type (external credential principals through the Tooling API). Items that cannot be named are listed as "Name not available (Id …)" with a count in the notes |
| Tabs | `PermissionSetTabSetting` |
| Muting | the muting set's own permissions, fields, objects and tabs; then, for those items only, what the other permission sets give (`FieldPermissions`, `ObjectPermissions`, `PermissionSetTabSetting`, the muted `Permissions*` fields, `SetupEntityAccess`) |
| Assignments | `COUNT()` on `PermissionSetAssignment` |

Why can a user see this record? reads (all `SELECT`, `COUNT()` or describe): the record and its
object (describe, `EntityDefinition` for the org-wide default), `User` and `Group` (owner), the
record's share table (`AccountShare`, `OpportunityShare`, `CaseShare`, `LeadShare`, `ContactShare`,
`<Object>__Share` for custom objects, `<Object>Share` otherwise; the parent and access field names
come from describe), for a Case or Opportunity with an account also the account's `AccountShare` rows,
the account owner and the owner's role settings, and `AccountTeamMember`, `Group`, `GroupMember`, `UserRole`, `Territory2` (active model),
`UserTerritory2Association`, `ObjectTerritory2Association`, `PermissionSetAssignment`, `SetupAuditTrail`
(only the sharing recalculation entries of the last 24 hours, and only when a share row comes from a sharing rule),
`PermissionSetGroup`, `ObjectPermissions`, `UserRecordAccess`, the team member objects and `COUNT()`
of child records. The groups a user is in are worked out upward, level by level, with a visited set
and a depth cap of 10, so loops cannot hang it.
The reads that do not need each other run together (at most 6 requests at a time; the two users are read at
the same time), and what does not change between two users is kept in the page's memory while the page is
open: the roles and territories, and the record's own sharing, account sharing, group names, permission
count and its sharing, restriction and scoping rules. A second run of Find out why on the same record, with other users, reads
only the user-specific parts. Choosing another record empties the record's part; "Read it again" reads everything afresh.
Nothing is stored in the browser or on disk.

User access summary and comparison reads `User`, `UserEmailCalendarSync`, `ActivityUsrConnectionStatus` (Einstein Activity Capture; see below), `PermissionSetAssignment`, `PermissionSetGroup`,
`PermissionSetGroupComponent`, `PermissionSet`, `MutingPermissionSet`, `UserLicense`,
`PermissionSetLicense`, `PermissionSetLicenseAssign`, `GroupMember` (with `Group`),
`UserTerritory2Association`, `CallCenter` (by the Id in `User.CallCenterId`), `EntityDefinition` (custom settings), `Organization` (its Id), a describe of each custom setting and one read of each hierarchy setting. Hierarchy settings are told from list settings by a describe call each (only hierarchy settings have a `SetupOwnerId` field; describes are cached, so a second user costs none), done 6 at a time with progress shown. At most 300 custom settings are checked; if the org has more, the page says so. The user search runs in the org (LIKE, limit 50), so it works with
thousands of users. When the org's territory feature is off, the page does not ask for it.

Einstein Activity Capture is read with plain queries only (never `COUNT()`: it returns 0 on both objects even when rows exist, so the page counts the rows it reads). **Neither EAC object is ever filtered with a `WHERE`**: a real org answers with a generic server error, so every row is read (page by page) and filtered in memory, for one user as well. `UserEmailCalendarSync` gives who is assigned to which configuration (`AssignedId` is a user, or a profile, `00e`; `ConfigurationId` has the `063` prefix), and `ActivityUsrConnectionStatus` gives one row per connected user with `ConnectivityStatus` (ACTIVE, PENDING, INITIALIZING, PROCESSING, NEEDSATTENTION, IDLE_STREAMING, DISABLED, NEEDSATTENTIONGLOBAL, NEEDSATTENTIONHYBRID, or blank). A blank status is common in real data and means the user has not connected yet. Its `UserName` holds the person's display name, not a username. The configuration name comes from the status row's `ConfigurationName`, joined through users who have both a status row and an assignment; a try with describeGlobal for an object with the `063` prefix is kept but finds nothing in some orgs. If no name is found the configuration reads "Unnamed configuration (Id 063...)". A profile assignment is expanded by reading `User WHERE ProfileId = <id>` (active and inactive). Who has access comes from `PermissionSetAssignment` where the assignee is active and the permission set has `PermissionsAutomaticActivityCapture` or `PermissionsStdAutomaticActivityCapture`. User names are read from `User` by Id in batches of 200 (Ids are checked before they go into a query), and profile names from `Profile`. Orgs without Einstein Activity Capture do not have these objects; the area then says so in plain words.

The session is the browser's `sid` cookie for the org, found the same way Salesforce Inspector finds
it. It is held in memory for that tab only and never stored. Visible text says "license"; data keys
keep the old `licence` spelling so saved files still load. Saved group files use
`sf-psg-snapshot/3` (it adds `apiVersion`, the Salesforce API version the group was read with, for example `"68.0"`); `/1` and `/2` files still load but do not record a version. A saved file from an earlier copy of the extension did not see the newest permissions, so Compare shows a note and the advice to read that group again and save its file again. The same note appears when the two groups were read with different API versions.

## Choose which tools show in the menu

Not every tool applies to everyone. Open **Settings** (the **Choose which tools show** button at the top of the Salesforce Capability Pack menu, next to the title, or right-click the
extension icon and choose **Options**) and untick the tools you do not use. They disappear from the Salesforce Capability Pack menu; tick
one again, or press **Show all tools**, to bring it back. Each change saves at once and says "Saved".

**Developer tools.** Under the list there is a "Developer tools" section with one box, **Show developer tools in the menu**. It is off until you tick it, and it stays on after you reload (it is kept by Chrome on this computer, like the other choices). While it is off, developer tools are not in the menu and not listed in Settings. When it is on, they appear below the others under a small "Developer tools" heading, and in Settings below the box, with the same on/off box, arrows and dragging. **Show all tools** brings back hidden tools but never turns this box on. If the pack has no developer tool, the section is not shown at all.

**Change the order.** The menu lists the tools in the order Settings shows them. Moves stay inside a group: a developer tool moves only among developer tools, and the first and last tool of each group have that arrow switched off. Press the up or down arrow beside a tool to move it
one place (the arrow stays under your keyboard focus, so you can press it again), or drag a row to a new place. The default order is three sections, then the developer tools:
- **Who can see or do what:** Why can a user see this record?, Where does a user get this permission?, Why can't this user see this field?, Who has this permission?, User access summary and comparison, Compare profiles, permission sets or groups, Why can't this user log in?
- **Problems and tickets:** What broke since yesterday?, Why did this fail?, Why does this case have this owner?, Will this email be delivered?, What breaks if this person leaves?, Did everything reach production?, Page details for a ticket
- **Records, fields and setup:** Record Finder, All fields of this record, Edit a related list, What happens if I change this account's owner?, What happens if I merge these accounts?, Where is it used?, Field list for Excel, Opportunity stage map, Forecast setup check, Search the Setup Audit Trail, Territory & role hierarchy, Why is this account in this territory, or not?, Einstein Activity Capture (email and calendar)

The developer group holds: Run a query (SOQL), Import or update records, What changed recently, with package.xml, Check a flow for common problems and Compare one flow, class or rule between two orgs. **Put tools back in the default order** returns both groups to it and does not change which tools are on
or off. Tools you have turned off still show in Settings, so you can move them and turn them back on.

**What the menu looks like.** On a Salesforce tab the menu has a **Find a tool** box at the top (type part of a name or a plain word such as "sharing"; Enter opens the tool when only one matches), the tools under the section headings above (a heading shows only while that section's tools stay together in your order), and a one-line description under each tool. The developer tools, when turned on, sit in a closed **Developer tools (N)** fold at the end; it opens by itself while the box finds one. On any other tab the menu says "Open a Salesforce page, then click this icon again." and shows titles only.

- Hiding a tool only removes it from the menu. It changes nothing in Salesforce and does not stop anyone opening the tool.
- Your choice is kept by Chrome on this computer only. It is never synced or sent anywhere, so on another computer (or
  another loaded copy of the extension) you choose again. Only the
  names of the tools you hid, and the tool names in the order you chose, are stored; nothing from Salesforce, no login and no user names.
- Tools added in a later version show up by default, at the end of your order.
- If Chrome cannot read the choice, every tool shows. When the page is opened from the dev server instead of the
  extension (`http://127.0.0.1:8780/settings.html`), changes are not kept.

## Allow changes to Salesforce

Settings has a switch, **Allow changes to Salesforce**. It is off. While it is off, every tool only reads your org. Five tools use it: **All fields of this record** (it shows a Change button on each field it may change), **Edit a related list** (it changes values in one related list of a record, after a review), **Import or update records**, **Why can't this user log in?** (it can unfreeze or unlock the user it shows) and **Einstein Activity Capture (email and calendar)** (its Add list can put people into one configuration, up to 200 at a time; never a move or a remove; not tried in a real org yet). Each tool's own section says whether it reads only.

- **It counts everywhere.** The switch is for every Salesforce org you open in this browser, production too. Turn it off when you do not need it.
- **It stays as you set it.** An update of the extension does not turn it on or off.
- **Every change goes through the same steps.** First a preview: each record, the field, the old value and the new value. Then you type the number of records. Outside a sandbox you also type the org's name. You can download the old values before and after saving.
- **What protects you.** A record that was changed by someone else since the preview is not saved over. The save stops after three groups of 200 records in a row with problems. At most 2,000 records in one run. Nothing is sent twice, and a save that gets no answer is reported as unknown, never repeated.
- **Which records.** Ordinary business records (accounts, contacts, cases, opportunities and similar) and custom objects. Never users, permissions, sharing or settings, with one narrow exception: a frozen user can be unfrozen and a locked-out user unlocked on "Why can't this user log in?" (see that page's section). Nothing is ever deleted.
- **Saves count as yours.** Changes are made as the user you are signed in as. Your org's flows, triggers and emails run as if you had typed the change in.
- **Putting old values back** with the downloaded file does not undo what the automation did.
- **Owners do not change by themselves.** Assignment rules are not run when saving, so saving a lead, case or account does not hand it to a new owner by rule. Flows and triggers in your org still run and can change an owner.

## Report a bug or suggest an improvement

The popup ends with a small footer line, "Report a bug · Suggest an improvement · v0.16.0", and every tool page has the same two links at the top right. They open a new tab on GitHub with a short form already started: which
tool, the extension version and your browser (for example "Chrome 131"). You read it, add what
happened, and press Submit yourself.

- Nothing is sent from the extension. It only opens the GitHub page. It never puts your org name,
  address, user names or anything from the org into the link.
- The repository is public, so anyone can read the page. To file an issue you need a free GitHub account;
  if GitHub asks you to sign in, sign in or create one, then press Submit.
- Describe problems with made-up names. Do not paste usernames, record data, org IDs, session IDs
  or screenshots that show org data.

## Tests

Offline, Node 18 or later, nothing to install:

```
node tests/run_tests.mjs
```

`python tests/make_samples.py` rebuilds the sample files and the icons.

## Try it without an org

```
python dev/dev_server.py --no-org
```

Open <http://127.0.0.1:8780/tools/compare-groups/compare-groups.html?demo=1> (two made-up groups from `samples/`)
or <http://127.0.0.1:8780/tools/user-access/user-access.html?demo=1> (two made-up users) or
<http://127.0.0.1:8780/tools/record-access/record-access.html?demo=1> (a made-up account and two made-up users) or
<http://127.0.0.1:8780/tools/record-fields/record-fields.html?demo=1> (a made-up account with every kind of value) or
<http://127.0.0.1:8780/tools/error-tracer/error-tracer.html?demo=1> (seven made-up debug logs) or
<http://127.0.0.1:8780/tools/who-grants/who-grants.html?demo=1> (a made-up org and three users) or
<http://127.0.0.1:8780/tools/audit-trail/audit-trail.html?demo=1> (518 made-up audit trail changes).

## Developing without reloading Chrome

`dev/dev_server.py` serves the pages and forwards their API calls to an org using the login the
Salesforce CLI already has, so a page can be tested against a real org in any browser tab:

```
sf org login web --alias my-sandbox        # once, if the CLI is not logged in to the org
python dev/dev_server.py --target-org my-sandbox
```

Open <http://127.0.0.1:8780/tools/compare-groups/compare-groups.html?dev=1> or `tools/user-access/user-access.html?dev=1`, or
`tools/record-access/record-access.html?dev=1&record=<record Id>`. The toolbar menu opens a tool as `tools/<tool>/<tool>.html?host=<org host>`
(the record tool adds `&record=<record Id>`).

- **A second org** (the user access page, "The same person in another org"): add `--second-org <alias>`. Its calls go
  under `/sf2/` and are forwarded the same read-only way; the page then offers that org by its real org name. Without
  it the page says there is no second org. In `?demo=1` a made-up second org (`samples/user_access_other_org.json`) is offered.
- **Read-only.** Only GET requests to `/services/data/` are forwarded; anything else gets 405 (except the change panel's saves, and only when the server was started with `--allow-changes`, below). One narrow extra route, `GET /sfmeta/read?type=SharingRules&names=Account,Case` (`/sf2meta/` for the second org), makes the fixed sharing-rule read for the page: the server checks the type against its own list and the names against a plain-name pattern (at most 10), builds the request itself and returns the answer. The four forwarding routes also refuse (403) a request that comes from another site (a `Sec-Fetch-Site` other than same-origin, or a foreign `Origin`) and any Tooling API path that runs code (`executeAnonymous`, `runTests`...).
- **Changes (`--allow-changes`).** Only to test the change panel against a throwaway org. The flag also forwards `PATCH` and `POST` to `/sf/services/data/vNN.N/composite/sobjects` and nothing else, with fixed checks on the body and headers (the record type must be a custom object, ending in `__c`, or one of the ordinary standard objects listed in `shared/org-write.js`). It refuses to start with `--no-org`, and when the org is not a Developer Edition org. It does not apply to `--second-org`. `GET /__changes` tells a page whether it is on. Without the flag, every method except GET is refused.
  A page of a tool has no browser storage here to hold the "Allow changes to Salesforce" switch, so the server adds the development script `dev/dev-changes.js` to the tool pages it serves, which stands in for the switch and turns it on (a small box in the corner turns it off and on again, to try what a page does then). It does this only with `--allow-changes`, or with `--no-org` and `changes=1` on the page's address (the made-up demo, for example `tools/record-fields/record-fields.html?demo=1&changes=1`). The released extension has no such script and no way to ask for one: the stand-in is refused inside the extension, and a test checks that only `shared/menu-settings.js` and `dev/` know about it.
- **The token stays in the server.** The page never sees it. The server listens on 127.0.0.1 only
  and refuses requests addressed to any other host name.
- **Live reload.** Pages reload by themselves within about two seconds of a file change in the
  extension. This also works for the unpacked extension loaded in Chrome: unpacked extensions
  read their pages from disk, so page, JS and CSS edits need no "Reload" click while the dev
  server runs. Changes to `manifest.json` still need one. The release zip does not live reload
  (its `shared/livereload.js` is replaced by a no-op at build time, so it makes no request). A development
  copy may log one failed request to `127.0.0.1:8780` per page load while the dev server is off.

## Files

Each tool has its own folder under `tools/`: `<tool>.html/.js/.css` is the page, `<tool>-read.js` reads Salesforce, `<tool>-logic.js` is pure logic. What several tools use is in `shared/`.

| Path | What |
|---|---|
| `manifest.json` | Chrome MV3 manifest (permissions: cookies, tabs, storage; Salesforce hosts only; registers the Settings page as the options page) |
| `menu.html`, `menu.js` | The toolbar menu: a menu of the tools that are turned on. Detects the org in the current tab and opens the chosen page |
| `settings.html`, `settings.js` | The Settings page: turn each tool on or off in the menu, move tools up or down inside their group (arrow buttons or dragging), and the "Show developer tools in the menu" box |
| `settings-logic.js` | What the Settings page does on a click: keeps the boxes in step with what is saved, then shows one status |
| `shared/tool-list.js` | The one list of tools (id, page, title, description) that the menu and Settings both read. Its order is the default menu order. Add a tool here |
| `shared/menu-settings.js` | The only file that uses `chrome.storage`: keeps the list of hidden tool ids (`hiddenTools`) and the chosen order of tool ids (`toolOrder`) in Chrome's local storage (this computer only); falls back to showing every tool in the default order |
| `tools/compare-groups/compare-groups.*` | The Compare profiles, permission sets or groups page |
| `tools/user-access/user-access.*` | The User access summary and comparison page (html, js, and a little extra css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/user-access/user-access-read.js` | Reads one user's access from the org (`readUserAccess`) |
| `tools/user-access/user-access-logic.js` | Turns user access into rows and compares two users, or one person in two orgs (`compareAcrossOrgs`); CSV. Pure, no browser APIs |
| `tools/user-access/user-access-orgs.js` | Which other orgs are open in this browser (`groupTabsByOrg`: tabs and a session finder in, distinct orgs out), the same-org check and the plain sentences. The general part now lives in `shared/orgs-logic.js` and is re-exported here; what stays is the wording about persons and custom settings. Pure |
| `shared/eac-logic.js`, `shared/eac-read.js` | Einstein Activity Capture, for the Einstein Activity Capture page and the User access page: status words, joining the two objects into rows, counts, filter (also by one configuration) and CSV (pure); and the reads (`SELECT` and one describeGlobal) |
| `tools/eac/eac.html`, `eac.js`, `eac.css`, `eac-read.js` | The Einstein Activity Capture page, and its reads for pasted names and permission assignments (`SELECT` only) |
| `tools/eac/eac-changes.js` | Einstein Activity Capture changes as text: picks, skip rules, the preview plan, tab-separated text, CSV and undo text, the typed configuration Id check, pasted-name matching (pure; nothing is loaded into the org by the extension) |
| `tools/page-details/page-details.*` | The Page details for a ticket page (html, js, extra css) |
| `tools/page-details/page-details-logic.js`, `page-details-read.js` | The ticket text and page kinds (pure; address cleaning is `cleanUrl` in `shared/pageurl.js`), and the org reads (`SELECT`/describe/GET only) |
| `tools/hierarchy/hierarchy.*` | The Territory & role hierarchy page (html, js, and extra css on top of `shared/pack.css`) |
| `tools/hierarchy/hierarchy-logic.js` | Builds, searches and exports a hierarchy (tree, branch, Excel layout). Pure, no browser APIs |
| `tools/hierarchy/hierarchy-read.js` | Reads territory models and territories from the org (`SELECT` only; roles come from `shared/roles-read.js`) |
| `tools/territory-check/territory-check.*` and its other parts | The "Why is this account in this territory, or not?" page (html, js, css), its reads, rules and made-up org; see `docs/tools/territory-check.md` |
| `tools/record-finder/record-finder.*` and its other parts | The "Record Finder" page (html, js, css), its search rules, reads and made-up org; see `docs/tools/record-finder.md` |
| `tools/record-fields/record-fields.*` | The All fields of this record page (html, js, and extra css on top of `shared/pack.css`) |
| `tools/record-fields/record-fields-logic.js`, `-read.js`, `-demo.js` | Pure value formatting, rows, search, copy and CSV; the reads (GET only); the made-up org for the demo and the tests (it also takes saves, in memory) |
| `tools/record-fields/record-fields-edit.js`, `-edit-logic.js` | Changing a value (only with the switch on): the page part (the Change buttons, the editors, the pending list, the shared panel) and the page wording and the check after a save |
| `tools/related-edit/related-edit.*` and its other parts | The Edit a related list page (html, js, css) and its reads, rules and made-up org; see `docs/tools/related-edit.md` |
| `tools/owner-change/owner-change.*` and its other parts | The "What happens if I change this account's owner?" page (html, js, css), its reads, rules and made-up org; see `docs/tools/owner-change.md` |
| `tools/merge-check/merge-check.*` and its other parts | The "What happens if I merge these accounts?" page (html, js, css), its reads, rules and made-up org; see `docs/tools/merge-check.md` |
| `shared/field-edit-logic.js`, `shared/field-edit-read.js` | The field edit rules (which field, what input, time zones, picklists, what changed since) and the two reads (allowed picklist values from the UI API, the record behind a pasted lookup), shared by "All fields of this record" and the related-list editor |
| `dev/dev-changes.js` | Development only: the stand-in for the switch, added by `dev/dev_server.py` to tool pages (see "Changes" in the dev server section) |
| `tools/record-access/record-access.*` | The Why can a user see this record? page (html, js, and extra css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/record-access/record-access-logic.js` | The route reasoning, the two-user difference, the verdict and the plain-text export. Pure, no browser APIs |
| `shared/metadata-read.js` | The one Metadata API read (`readMetadata`, SOAP, only the allow-listed type SharingRules, names checked, fixed request), plus a small XML reader. The only code that sets a request method other than GET (a test checks) |
| `tools/record-access/record-access-sharing.js` | Pure: parses sharing rules and matches them to a share row (group and level, then owner or criteria) |
| `tools/record-access/record-access-read.js` | Reads the facts for it from the org (`SELECT`, `COUNT()` and describe only; each area fails softly into notes) |
| `tools/flow-usage/flow-usage.*` | The Where is it used? page (html, js, and extra css on top of `shared/pack.css`) |
| `tools/flow-usage/flow-usage-scan.js` | Looks inside one flow version for a field, text or an Id; also lists each record element's object and operation (get, create, update, delete), the trigger and how the flow starts (`startInfo`). Pure, no browser APIs |
| `tools/flow-usage/flow-usage-object.js` | The object view: groups, run order, entry conditions in words, changes and reads, CSV. Pure, no browser APIs |
| `tools/stage-map/stage-map.*` and its other parts | The "Opportunity stage map" page (html, js, css), its reads, rules and made-up org; see `docs/tools/stage-map.md` |
| `tools/forecast-check/forecast-check.*` and its other parts | The "Forecast setup check" page (html, js, css), its reads, checks and made-up org; see `docs/tools/forecast-check.md` |
| `tools/field-list/field-list.*` | The Field list for Excel page (html, js, and extra css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/field-list/field-list-logic.js` | The type in words, the required rule, picklist text, rows with the states of description and last change, search, filters and counts, the CSV and Excel text with the 32,767 rule. Pure |
| `tools/field-list/field-list-read.js` | Reads the list of objects, each object's describe and its `FieldDefinition` rows (GET only, through `SfApi`, at the org's newest API version) |
| `tools/field-list/field-list-values-logic.js` | The words, sorting and CSV of "Count each value of a picklist" |
| `tools/field-list/field-list-values-read.js` | Counts each value of a picklist or multi-select picklist (GET only, through `SfApi`; Tooling for the inactive values of a custom field) |
| `tools/field-list/field-list-demo.js` | The made-up org behind `?demo=1` |
| `tools/flow-usage/flow-usage-read.js` | Reads the flow list (`FlowDefinitionView`) and one flow version at a time (Tooling `Flow.Metadata`), `SELECT` only |
| `tools/flow-usage/flow-usage-places.js` | The other places that use a custom field or object: kind words, grouping, the standard-field line, the 2,000 note, ticket text and CSV rows. Pure, no browser APIs |
| `tools/flow-usage/flow-usage-places-read.js` | Reads those places from Salesforce's dependency list (Tooling `MetadataComponentDependency`, `SELECT` only) |
| `tools/flow-usage/flow-usage-buttons-read.js` | Reads custom buttons and links (Tooling `WebLink`, `SELECT` only) and looks for a field in their URL, merge fields and JavaScript |
| `tools/flow-usage/flow-usage-coverage.js` | The coverage list of a field search (22 places) or a text search (flows and Apex): the places, the reasons, the lines, the top line, ticket text and CSV rows. Pure, no browser APIs |
| `tools/flow-usage/flow-usage-readers.js` | The slot a place reader plugs into (`READERS`) and `runReaders`; the reader shape is in its header |
| `tools/flow-usage/flow-usage-memory.js` | What the page keeps for its life (GET answers by address, memory only), the calls-left words and the low-calls limit |
| `tools/error-tracer/error-tracer.*` | The "Why did this fail?" page (html, js, extra css on top of `shared/pack.css`) |
| `tools/error-tracer/error-tracer-logic.js` | Reads one debug log text in a single pass into plain findings (what failed, where, which rule or flow step, notes); Copy text. Pure, no browser APIs |
| `tools/error-tracer/error-tracer-read.js` | Reads the log list (one `SELECT` on `ApexLog`), one log's body (`GET`) and the error messages of the validation rules a log blames (one `SELECT` on `ValidationRule`, Tooling API). GET only; never touches a trace flag or debug level |
| `tools/who-grants/who-grants.*` | The "Where does a user get this permission?" page (html, js, extra css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/who-grants/who-grants-logic.js` | Turns what was read into the answer: places, muting, implied access, session and expired assignments, the copy text, the pick lists. Pure, no browser APIs |
| `tools/field-visibility/field-visibility.*` | The "Why can't this user see this field?" page (html, js, extra css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/field-visibility/field-visibility-logic.js` | Turns what was read into five checks (object, field access, record type, page layout, Lightning page), the headline that names the first one that hides the field, the plain wording and the copy text. Pure, no browser APIs |
| `tools/field-visibility/field-visibility-read.js` | The reads for the user, object, field access, record type, layout and Lightning page (GET and `SELECT` only, REST and Tooling); each part fails on its own and becomes "Not sure" |
| `tools/field-visibility/field-visibility-demo-org.js` | The made-up org behind `?demo=1` (three invented users), answering the same reads behind a real `SfApi` |
| `tools/login-check/login-check.*` | The "Why can't this user log in?" page (html, js, extra css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/login-check/login-check-logic.js` | Plain words for sign-in statuses, the headline order, login hours and IP ranges, the passkey rule, the copy text and the demo's made-up org. Pure, no browser APIs |
| `tools/login-check/login-check-read.js` | The queries (`SELECT` only) for the user, lock state, Login History, Verification History, assignments, the org time zone and one profile's Tooling `Metadata`; each part fails on its own |
| `tools/email-check/email-check.*` | The "Will this email be delivered?" page (html, js, extra css on top of `shared/pack.css`) |
| `tools/email-check/email-check-logic.js`, `-senders.js`, `-read.js`, `-demo.js` | Domain checks and the answer, the sender of a flow step or alert, the reads (GET and `SELECT` only), the made-up demo org |
| `tools/who-grants/who-grants-read.js` | Reads the user's assignments, groups, parts, muting sets and the object or field permissions for one permission (GET and `SELECT` only; the newest API version for this page only) |
| `tools/leaver-check/leaver-check.*`, `leaver-check-logic.js`, `leaver-check-read.js`, `leaver-check-demo.js` | The "What breaks if this person leaves?" page, its pure logic (findings, headline, copy, CSV), the reads (SELECT and the fixed rule read only) and the made-up demo org |
| `shared/rule-xml.js` | `parseAssignmentRules` and `parseEscalationRules`: the Metadata API rule answers as plain rules (case routing re-exports them) |
| `tools/what-broke/what-broke.*`, `what-broke-logic.js`, `what-broke-read.js`, `what-broke-sections.js`, `what-broke-flows.js`, `what-broke-jobs.js`, `what-broke-loads.js`, `what-broke-stopped.js`, `what-broke-deploys.js`, `what-broke-logins.js`, `what-broke-approvals.js`, `what-broke-limits.js`, `what-broke-quiet.js`, `what-broke-viewer.js`, `what-broke-demo.js`, `shared/login-words.js` (also used by login-check), `shared/current-user.js` (also used by Page details) | The "What broke since yesterday?" page: the frame (period, answer, copy, CSV, the section contract) and one small module per section; the demo is a made-up org behind the same reads. GET and SELECT only |
| `tools/who-has/who-has.*` | The "Who has this permission?" page (html, js, extra css on top of `shared/pack.css`, `shared/user-picker.css` and `shared/permission-pages.css`) |
| `tools/who-has/who-has-logic.js` | Turns what was read into the people, the places, what is not counted, the counts, the "at least" / "up to" / "about" wording and the caveats (groups being recalculated, session activation not known), the CSV and the copy text. Pure, no browser APIs |
| `tools/who-has/who-has-read.js` | Reads every permission set, the groups, the object or field permissions and then the assignments of the places that can give it, in chunks with progress and Stop (GET and `SELECT` only) |
| `tools/who-has/who-has-list.js` | The list that draws only the rows on screen |
| `shared/permission-logic.js`, `shared/permission-read.js` | What "Where does a user get this permission?" and "Who has this permission?" share: the pick lists, Setup links, which permissions cover which, muting, what one assignment gives, and the permission reads |
| `shared/permission-picker.js`, `shared/combo.js`, `shared/permission-pages.css` | The "choose the permission" boxes, the search box helper and their styles, used by both pages |
| `tools/query/query.*` | The "Run a query (SOQL)" page (html, js, extra css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/query/query-logic.js` | The check before any request, suggestions at the cursor, rows to columns, sorting, filtering, CSV and Excel text, errors in plain words. Pure |
| `tools/query/query-read.js` | Reads the query in steps (GET only, through `SfApi`) and the object and field lists for suggestions |
| `tools/query/query-demo.js` | The made-up org behind `?demo=1` |
| `tools/recent-changes/recent-changes.*` | The "What changed recently, with package.xml" page (html, js, extra css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/recent-changes/recent-changes-types.js` | The kinds of component it reads and how each one's name in a package.xml is built. Pure |
| `tools/recent-changes/recent-changes-logic.js` | The period, filters, groups, ticks, the package.xml text, the CSV and the honest wording. Pure |
| `tools/recent-changes/recent-changes-read.js` | Reads each kind (GET only, through `SfApi`, at the org's newest API version) and the lookups and exact names it needs |
| `tools/recent-changes/recent-changes-demo.js` | The made-up org behind `?demo=1` |
| `tools/compare-component/compare-component.*` | The "Compare one flow, class or rule between two orgs" page (html, js, extra css on top of `shared/pack.css`) |
| `tools/compare-component/compare-component-logic.js` | The line diff (Myers, linear space), side-by-side rows, folding, flow metadata as stable text, validation rule lines, matching by API name, the copy text. Pure |
| `tools/compare-component/compare-component-read.js` | Reads the names and one item from one org (GET only, through `SfApi`; Apex by name, validation rules by object and name, flows by API name) |
| `tools/compare-component/compare-component-demo.js`, `samples/compare_component_demo.json` | The made-up orgs behind `?demo=1` |
| `tools/flow-check/flow-check.*` | The "Check a flow for common problems" page (html, js, extra css on top of `shared/pack.css`) |
| `tools/flow-check/flow-check-logic.js` | The five checks, the connector graph, the findings, the summary and the CSV. Pure |
| `tools/flow-check/flow-check-read.js` | Reads the list of flows, the newest API version and each flow's contents (GET only, through `SfApi`, using `shared/flows-read.js`) |
| `tools/flow-check/flow-check-demo.js`, `samples/flow_check_demo.json` | The made-up org behind `?demo=1` (invented flows) |
| `tools/import-records/import-records.*` | The "Import or update records" page (html, js, extra css on top of `shared/pack.css` and `shared/change-panel.css`) |
| `tools/import-records/import-records-logic.js` | Reading pasted text and files, matching columns, the date and number questions, every cell to a value, the check of every row, the result of every row, the downloads. Pure |
| `tools/import-records/import-records-read.js` | The object list, the description of one object, and which Ids exist (GET only, 100 Ids per query) |
| `tools/import-records/import-records-demo.js` | The made-up org behind `?demo=1` (it also answers the save, in memory) |
| `shared/records-handover.js` | Hands rows from the query page to the import page in memory (postMessage with origin, window and one-time key checks). Pure apart from the windows it is given |
| `tools/audit-trail/audit-trail.*` | The "Search the Setup Audit Trail" page (html, js, extra css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/audit-trail/audit-trail-logic.js` | Period bounds, changes, the search words, the type-of-change list, the three pick lists and their counts, sorting, the honest wording, the copy text, the CSV rows and the demo's fake org. Pure, no browser APIs |
| `tools/audit-trail/audit-trail-flownames.js` | The "Flow name changes" type: the comparison of the names a flow had, the rows, the words, the copy text and the CSV rows. Pure |
| `tools/audit-trail/audit-trail-kinds.js` | The fixed table of plain names for Salesforce's own codes. Pure |
| `tools/audit-trail/audit-trail-pipeline.js` | Filtering in small slices, so the page stays smooth with a very long list. Pure |
| `tools/go-live-check/go-live-check.*` | The "Did everything reach production?" page (html, js, css on top of `shared/pack.css` and `shared/user-picker.css`) |
| `tools/go-live-check/go-live-check-logic.js` | The comparison of two orgs: matching by API name, which scheduled jobs can be matched, "not compared" for lists that could not be read, hiding, the verdict, the CSV rows. Pure |
| `tools/go-live-check/go-live-check-read.js` | Reads flows, validation rules, scheduled jobs, custom fields, field access and objects from one org (GET and SELECT only), and asks Salesforce whether a field can have access settings |
| `shared/orgs-logic.js`, `shared/orgs-read.js` | What the pages that compare two orgs share: grouping the open tabs by org, the same-org check, choice labels and messages, side names; finding the other open orgs. Used by User access summary and comparison and Did everything reach production? |
| `tools/case-routing/case-routing.*` | The "Why does this case have this owner?" page (html, js, css on top of `shared/pack.css`) |
| `tools/case-routing/case-routing-logic.js` | History pairing, assignment rule entries and first match, flow and Omni-Channel wording, the ticket text. Pure |
| `tools/case-routing/case-routing-read.js` | Reads the case, its history, the rule list and entries, flows and Omni-Channel (GET and SELECT, plus the one fixed Metadata read) |
| `tools/case-routing/case-routing-all.*` | The "All case routing rules" page, linked from the case page (html, js, css on top of `shared/pack.css` and `case-routing.css`) |
| `tools/case-routing/case-routing-all-logic.js` | Every rule entry, flow and routing configuration as lists in plain words, the search filter and the CSV rows. Pure |
| `tools/case-routing/case-routing-all-read.js` | Reads all Case assignment rules and their entries, the routing configurations, queues and which queues take Cases (GET and SELECT, plus the one fixed Metadata read); flows come from `case-routing-read.js` |
| `shared/criteria.js`, `shared/criteria-read.js` | Rule criteria checked against one record (picklist labels, record type names, boolean filter), shared by record access and case routing |
| `shared/flows-read.js`, `shared/flow-scan.js` | Reading flows and looking inside them, shared by flow usage and case routing |
| `tools/audit-trail/audit-trail-read.js` | The query text and the reader (the whole period, six pages at a time handed over in order, retries, Stop and Keep searching, the limit, plain errors). GET only |
| `shared/urlcontext.js` | Turns a Salesforce page address into an object and field. Pure |
| `shared/sfread.js` | `readOrg`: the org name and edition shown in each page's header |
| `shared/org-write.js` | The only code that sends a change to an org: previews, the typed confirmation, the two fixed requests (update and create), the object allow list. Used by the tools that can change something (`record-fields`, `related-edit`, `import-records`, `login-check`, `eac`), through `change-panel.js` |
| `shared/change-panel.js`, `shared/change-panel.css` | The panel every tool uses to show a planned change and save it: preview, confirmation boxes, progress, results, two downloads. Draws one sentence and no button while the switch is off |
| `shared/csv.js` | `toCsv`: CSV with a BOM, formula-guarded (a plain negative number is not guarded); `csvGuards`: the rule. Pure |
| `shared/pack.css` | The stylesheet every page loads first |
| `shared/sfconn.js` | Session lookup and REST client (query with paging, describe, and `getText` for a plain-text GET such as a log body) |
| `tools/compare-groups/compare-groups-read.js` | Reads one group into a snapshot |
| `tools/compare-groups/compare-groups-logic.js` | Compares two snapshots; plain-language labels; CSV export. Pure, no browser APIs |
| `shared/feedback.js` | Builds the GitHub new-issue link (tool, version, browser only). Pure, no browser APIs |
| `shared/roles-read.js` | `readRoles`: the role list (portal roles left out), used by the hierarchy and record-access pages |
| `shared/users-read.js` | `searchUsers`: the user search used by the user-access, record-access, who-grants and field-visibility pages |
| `shared/users-logic.js` | `matchUsers`: the user search for the demos. Pure |
| `shared/recordid.js` | `recordIdFromUrl`, `looksLikeId`: find a record Id in an address or pasted text. Pure |
| `shared/pageurl.js` | `cleanUrl`: keeps only the path and list view name of a page address. Pure |
| `shared/user-picker.css` | The user list, inactive tag and error details styles used by the user-access, record-access, who-grants and field-visibility pages |
| `shared/pick.js` | Matching for the group search box |
| `shared/livereload.js` | Reloads the page on file changes while the dev server runs (unpacked copies only; the release zip gets a no-op version) |
| `dev/dev_server.py` | Local dev server: pages, read-only org proxy through the `sf` CLI login, live reload |
| `samples/` | Two synthetic snapshots, two synthetic users, a synthetic record with two users for the record demo, and a synthetic territory model set and role list, each with made-up users (example.com addresses), plus a synthetic set of flows (`flow_usage.json`), seven made-up debug logs and a made-up rule table (`error_tracer_demo.json`) and a made-up org for the permission lookup (`who_grants_demo.json`), for the demos and the tests (the hierarchy and flow samples are written by hand, not by `make_samples.py`) |
| `tests/` | Offline tests and the sample generator. `org_write_tests.mjs` and `org_write_hardening_tests.mjs` test the switch, `shared/org-write.js` and the downloads, and scan every source file for a way to send; `dev_server_tests.mjs` runs `dev_server_write_check.py` (the dev server's `--allow-changes`) |

## License

Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify, or
distribute this software without written permission.

The IBM Plex Sans and IBM Plex Mono fonts in `shared/fonts/` are the exception: they belong to IBM and are used under the SIL Open Font License 1.1. The license texts are in that folder, next to the fonts.

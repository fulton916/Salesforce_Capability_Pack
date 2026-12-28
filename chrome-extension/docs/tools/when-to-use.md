<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Which tool answers which question

Moved here from `chrome-extension/CLAUDE.md` (rules audit 2026-12-28), so it is read only when someone asks which tool to use. The titles are the ones in `shared/tool-list.js`. When a tool is added, add a line for the question it answers.

- "What's the difference between these two PSGs?", "does group X give anything group Y doesn't?",
  "is the sandbox PSG the same as production?" → Compare profiles, permission sets or groups.
- "What can this user access?", "how do these two users differ?" → User access summary and comparison.
- "Who is in each Einstein Activity Capture configuration, who is not connected, can I get one configuration's people into Excel, or prepare an add, move or remove?" → Einstein Activity Capture (email and calendar).
- Field-level scoping for translations → `sf-translation-toolkit`, not this.
- Removing assignments → `sf-user-access-teardown`, not this.
- "Show me the whole role or territory tree", "get one branch into Excel" → the hierarchy page.
- "Why is this account in this territory?", "why is it missing from that one?", "which rule line failed?" → Why is this account in this territory, or not?
- "Why can (or can't) this user see this record?", "why does A see it and B not?" → the record access page.
- "I only know part of a name, number or phone: find the record and open it" → Record Finder.
- "Change the Title and Phone of many contacts on one account at once" → Edit a related list.
- "What happens to the contacts, opportunities, teams and shares if I change this account's owner?" → What happens if I change this account's owner?
- "I am about to merge duplicate accounts: what will I lose, and will Salesforce allow it?" → What happens if I merge these accounts?
- "Which flows use this field?", "what does each flow do with it?", "which flows mention this record Id?",
  "which flows run when an Account is saved, and in what order?", "which flows change or read Accounts?" → Where is it used?
- "I need to raise a ticket and give support my org, user and page" → Page details for a ticket.
- "A user hit an error: what failed, where, and for which user?" (from a debug log) → "Why did this fail?"
- "Does this user get Delete on Account / View Setup / Edit on this field, and from where? Did muting remove it?" → Where does a user get this permission?
- "Why can't this user see this field on the record page: field access, record type, layout or Lightning page?" → Why can't this user see this field?
- "Who can delete accounts, who has Modify All Data, and how did each of them get it?" (the whole list, for an auditor) → Who has this permission?
- "We are deactivating this person: what will stop working and what needs a new owner?" → What breaks if this person leaves?
- "Which sender addresses will Salesforce refuse because their domain is not verified, and which flows or email alerts use them?" → Will this email be delivered?
- "Who changed this permission set, field or user in Setup, and when?" (without downloading the audit trail file) → Search the Setup Audit Trail.
- "We went live: what did not arrive in production, or arrived switched off?" (flows, validation rules, scheduled jobs, custom fields) → Did everything reach production?
- "Why did this case go to that queue or person?" (owner history, assignment rule, flows, Omni-Channel) → Why does this case have this owner?
- "Show me every case assignment rule entry, flow and Omni-Channel routing configuration in one list / in Excel" → the "See all case routing rules" page (a link on Why does this case have this owner?).
- "What changed in the last week, and can I get it as a package.xml?" → What changed recently, with package.xml.
- "Document these objects: every field with its type, description, help text, required setting, picklist values and last change, in one Excel file; which custom fields have no description?" → Field list for Excel.
- "What opportunity stages do we have, which record types and sales processes use them, and which look wrong?" → Opportunity stage map.
- "Why is our forecast wrong: which roles or territories have no forecast manager, who forecasts after leaving, and who has no quota?" → Forecast setup check.
- "Which flows have risky steps: records changed inside a loop, steps with no error path, record Ids typed in, old API versions, no description?" → Check a flow for common problems.
- "Is this class, trigger, flow or validation rule the same in production as in the sandbox, and what exactly differs?" → Compare one flow, class or rule between two orgs.

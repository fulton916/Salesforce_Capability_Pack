<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Why is this account in this territory, or not?

## Why is this account in this territory, or not? (issue 331)

A read-only page, `tools/territory-check/territory-check.html`, id `territory-check`. For one account it shows which territories it is in and how (by a rule, with the rule names, or by hand, with who and when), why it is or is not in any territory of the model (each rule, each line, the account's value, Yes / No / May match), and every territory where the rules and reality disagree. The menu passes the record open in the tab (`?record=`); an account runs by itself, anything else gets a plain message. Links `shared/pack.css`, `shared/user-picker.css` and adds `territory-check.css`. Files: `territory-check-logic.js` (pure), `-read.js`, `-demo.js`, page `territory-check.js`. Tests: `tests/territory_check_tests.mjs` with `tests/territory_measured.json`. The bar: our "Why does this case have this owner?" page.

- **Facts** (`sf-territory-check/1`): `{readAt, apiVersion, tm: "on" | "off", account: {id, name, created, lastModified, values}, models: [{id, name, state, lastRun, activated, created}], modelId, territories: [{id, name, developerName, parentId}], rules: [{id, name, developerName, active, filter, objectType, lastModified}], items: [{ruleId, field, op, value, sortOrder, lastModified}], links: [{ruleId, territoryId, inherited, lastModified}], members: [{territoryId, cause, lastModified, by}], otherTerritories: [{id, name, modelId}], describe, parts}`. `values` is keyed by field API name; a lookup or record type is keyed by the name it points to (`Owner.Name`, `Parent.Name`, `RecordType.Name`). `parts.<id>` is `{state: "read" | "unreadable" | "stopped", raw?}` for `models`, `members`, `territories`, `rules`, `items`, `links`, `describe`, `values`, `names`, `others`.
- **Reader** (`readTerritoryFacts`): GET only, 4 reads at a time, Ids in `IN` lists of 200. Only the account read is fatal, and a 401. Fewer rows than `totalSize` is a failed read. `INVALID_TYPE` on `Territory2Model` gives `tm: "off"`. Items and links are asked by the rule Ids, so a failed rules read marks them unread too. When the read with the names fails it is tried once without them, and only `names` is marked unread. Changing the model reads again.
- **Logic**: `analyze(facts)` evaluates each rule once and each territory once; `territoryAnswer(model, id)` builds the words. Every line and every rule goes through `checkCriteria` (`shared/criteria.js`); this file only adapts the inputs (`adaptLine`: picklists, multi-selects and names as text, checkboxes as "1"/"0", dates cut to the day).

### Rules kept

- A territory with no switched-on rule of its own gets nobody, whatever the rules above it say. A switched-off rule is ignored.
- A territory with such a rule must match all of its own switched-on rules and every switched-on rule that any territory above it (any depth, gaps allowed) holds with "also applies to territories below", with or without its own `RuleTerritory2Association` row for it. A rule counts once. These rules are shown on the territory's answer, matching or not, with the name of the upper territory.
- A hidden rule above that applies below, a parent that cannot be seen (at any height) or parents in a circle: a "yes" becomes "may", a certain "no" stays "no".
- If at least one active rule of its own is "only this territory", the territory gets every account that meets its rules. If all its own are inherited, it gets an account only when no territory anywhere below also meets its rules (its own and those from above). A "may" below makes it "may" above. An account added by hand below does not count.
- A rule that says no marks the lines that caused it (`decidingLines`): the lines of any smallest set that, answered the other way, would stop the "no". The filter logic is applied by `checkCriteria` on stand-in lines. So an OR met by another line is not marked, and a "Yes" under NOT is ("The logic counts this match against the rule."). Only those lines get the failure style, and the copy says "This line is why the rule does not match.", or "This line counted against the rule." when the rule has filter logic and several lines are marked.
- The headline of a rule without filter logic says what the rule needs (all its failed lines). With filter logic it states facts only: "the rule "R" does not match its filter logic ...", then every marked line in line order with its number, its condition, Yes or No and the account's value; a marked "Yes" line adds "and the logic counts that against the rule". It never says what to change.
- Salesforce allows at most 10 lines in a rule (measured on 2026-12-21, API 67: `MAX_TM_RULE_ITEMS_EXCEEDED` on the 11th), so the smallest sets are always tried. As a guard, above 12 lines with a known answer no line is marked or named. Several failing rules are joined with "; also", or ". Also," when one has filter logic.
- A territory that loses the account to a lower one names the lower territories that get it by the rules (all of them), or the ones that may.
- When the models or the model's territories were not read, only the number of territories the account is in is said, never "none" or "other models".
- The page shows "Check a territory" and its answer above "Territories this account is in now"; the copy has the checked territory right after the account and model.
- "Could not be decided" names every line that may match, with the account's value and the reason. The count under "Rules and territories do not agree" is a warning when a read failed, or when an undecided territory depends on something not read or not seen (a field you cannot see, a rule not found or without lines or with filter numbers that do not fit, a parent that cannot be seen or parents in a circle). It is plain only when every one is undecided because a comparison cannot be certain. A territory with only switched-off rules names them and says whether the account matches.
- The advice under the explanations follows the model: active, tick the box and save or run the rules; planning, only run the rules; any other state, none (not checked). The explanations about saving an account are given for the active model only.
- A row added by hand stays, and is never counted as a disagreement.
- A comma in a rule value is shown as separate values joined with "or" wherever the value is written (table, headline, doubt, copy), for every operator; an empty part shows as (empty). On a number field, a value that looks like one number with thousands separators ("1,000") also gets a hint on its line. A short note goes at the end of the headline only when the headline itself quotes that line's value.
- The account's picklist value is shown with its label where the two differ (`"Banking" (label "Banking Services")`), each value of a multi-select; a date-time is shown in UTC with "(UTC)", like the rule's value.
- A failed read of the lines only, or of the rule assignments only, says so; "The rules could not be read" is said only when the rules themselves (or both) were not read. A count of 0 undecided territories is not said.
- A failed read is named on the page and in the copy, its raw text goes to Technical details, and answers that depend on it say they could not be checked, never "no rule" or "not in".
- Disagreements are explained only as possibilities ("could be because"), from the dates.
- A rule linked to a territory but not found (hidden or removed) makes that territory "may" unless another rule already says no.

### What was measured (developer org, 2026-12-21, API 67, by saving accounts with the rules on)

The page's words come from this table; do not add a rule from memory. The measured cases are `tests/territory_measured.json` (137 line cases x 9 accounts, and 65 territories x 9 accounts).

| What | What Salesforce did |
|---|---|
| A comma in a value | any of them (equals, contains, startsWith, includes), none of them (notEqual, notContain, excludes); numbers too: greater than "1,000" is more than 1 or more than 000 |
| Text | ignores case; contains and startsWith with an empty value match all; notContain with an empty value matches nothing |
| Picklist | only the API value counts, never the label |
| Multi-select | the stored value is compared with API values; Salesforce stores the label, so a different label never matches; equals compares the whole "Red;Green" |
| Lookup and record type | the name is compared, also for ordering (as text); an Id or a record type API name never matches |
| Checkbox | stored as "1" / "0" |
| Blank number | no for <, >, <=, >=; yes for notEqual a number and for equals empty; lessThan with an empty rule value is no |
| Blank date | no for every operator with a written value, notEqual included; yes for equals empty |
| Text and picklist ordering | compared as text: blank first, digits before letters, shorter before longer; punctuation and spaces are not plain |
| Dates and date-times | dates stored as "2026-12-31 00:00:00"; date-times in UTC, equals means that moment |
| Rules from above | a territory with its own switched-on rule must also meet every switched-on rule above that applies below, at any depth; with none of its own it gets nobody |
| By hand | stays when the rules do not match; keeps the cause "by hand" when they do |
| Saving with rules on | removes a territory the account no longer matches (rule rows only); with rules off nothing changes |
| `LastRunRulesEndDate` | stayed empty after saves that placed accounts; running the rules from Setup was not tried |

Always "May match", because not measured or not certain: percent, time, geolocation and encrypted fields, `within`, currency with several currencies, a field that could not be read, a field with another prefix than `Account.`, TODAY and other word dates (a blank date is still "No"), ordering on text where a character other than a letter or digit matters, an ordering with an empty text value, includes/excludes on anything but a multi-select, other comparisons on a multi-select or checkbox, a rule with no lines or with filter numbers that do not fit its lines.

Measured cases that answer "May match" (the test lists them by case and account): TODAY and other word dates (Ex06, Fi11, Fi12, Fi13, Fi14, Op71), punctuation or spaces in text ordering (Fi01, Mo22, Op32 to Op35) and `within` (Op84). No measured territory answer is "May match".

### What was not tested

- Whether Setup's "Run Rules" also uses switched-off rules.
- Opportunity and lead territories, and who can see the account because of a territory.
- The extension's cookie session and the toolbar path. The reader and page were run read-only through the dev server against the developer org on 2026-12-21.

### Demo

`?demo=1`: a made-up org with four accounts (by a rule, by hand, fails on one line, OR logic, two rules, a lower territory, a rule from an upper territory that fails, a switched-off rule, matches but not there, there but no longer matches, may match, a label in a multi-select, an Id in a lookup, a failed read, Territory Management off). "Things to try" opens each. `?dev=1` works with the dev server, also with `&record=<account Id>`.

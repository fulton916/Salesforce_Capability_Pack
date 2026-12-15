<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Error Tracer: read a debug log

## Error Tracer: read a debug log (seventh tool)

A read-only page, `tools/error-tracer/error-tracer.html`, for an admin chasing an error a user hit. The page
lists the steps for turning on a debug log in Setup (done by the person, never by the page), reads the list of
`ApexLog` rows and one log's body (and, for a validation rule the log gives no message for, that rule's message from its setup), and shows what failed, where and for which user in plain words, with the raw
lines folded under each finding. Links `shared/pack.css` and adds `error-tracer.css`.

- `shared/sfconn.js` `SfApi.getText(path)` — a GET that returns the body as text (a log body is not JSON). Same
  Bearer header and the same errors as `get` (401 wording, Salesforce message in `detail`); never sets a method.
- `tools/error-tracer/error-tracer-read.js` — `readLogList(api)` (one SELECT on `ApexLog`, `ORDER BY StartTime
  DESC LIMIT 100`, rows `{id, userId, userName, operation, request, application, status, location, startTime,
  durationMs, length}`), `readLogBody(api, id)` (checks `isLogId` first, then `getText` on
  `/sobjects/ApexLog/<id>/Body`), `plainProblem(e, what)` -> `ReadProblem` (plain `message`, raw Salesforce text
  in `raw` for the folded Technical details; the 403 wording says seeing logs, especially other people's, may need
  extra permission and names no permission). `readRuleMessages(api, ids)` (issue #239): for validation findings that have a rule Id but no message in the log, one read-only Tooling GET query `SELECT Id, ErrorMessage, ErrorDisplayField FROM ValidationRule WHERE Id IN (...)` (Ids that fail `isRuleId` are dropped first; no valid Id, no query). It never throws: it returns `{rules, error}`, `rules` keyed by the Id's first 15 characters, each `{message, displayField}`; `error` holds Salesforce's text.
- Issue 65 changes: `listNote(count)` (read.js; exactly `LIST_LIMIT` logs back gives "Showing the newest 100 logs. Older ones are not listed.", shown after the "N of M logs shown" line); `analysis.tone` is "good" | "neutral" | "bad" and the page styles the headline from it: green only when the levels line is present, every area is recorded and the log is not cut off, else "No errors found in the parts of this log that were recorded" (neutral; "No unhandled errors..." with handled ones); a log with no levels line gets "No errors found in this log" (neutral, subline "The log does not say what it recorded."). Apex Code needs Info (`CATEGORIES`); the page steps and README say Info or finer for all four areas (the analyser reads only events logged at Info or coarser). A 403 with `REQUEST_LIMIT_EXCEEDED` (`isRequestLimit`, errorCode or message or detail; checked before the permission wording) gives `REQUEST_LIMIT_TEXT`. The same text and check live per tool in `audit-trail-read.js` and `page-details-read.js` (`failureCause` returns "limit"); no shared file, no cross-tool import. Header says "Local dev server" and "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab." on all three pages.
- `tools/error-tracer/error-tracer-logic.js` — pure. `analyzeLog(text, {length})` is one pass over the lines with
  a code-unit stack (no per-line work beyond one regex, so a 20 MB log is fine); returns `{version, levels,
  coverage, user, findings, problemCount, handledCount, notes, cutOff, headline, subline, lines}`. Finding kinds:
  `apex`, `save`, `validation`, `flow`, `limit`; each has `title`, `message`, `where`, `steps`, `time`,
  `elapsedMs`, `handled`, `count`, and `start`/`end` line numbers for `rawAround(analysis, finding)`. Other
  exports: `explainSaveError`, `frameWords`, `flowPointer`, `summaryText`, `isLogId`, `filterLogs`,
  `userChoices`, `whatRan`, `statusWords`, `humanSize`, and (issue #239) `isRuleId`, `needsRuleMessage`, `ruleIdsToLookUp`, `applyRuleMessages` and `resultWords`. `applyRuleMessages(analysis, {rules, error})` puts a found message into the card, labelled as from the rule's setup in the org and not from the log, and `detailLines` adds "Shown at: <field>"; a rule not found keeps "The log does not include the rule’s error message." and adds that it could not be looked up in the org either (Salesforce's error goes into Notes). A message from the log is never replaced. `resultWords` shows a log whose status is Success but which holds an unhandled problem as "Success (the log ran to the end; this does not mean the save worked: see the problem below)", on the page and in Copy text. (Issue #241) Salesforce stores the log's Status in the log user's language, so `statusWords` accepts a short named list of confirmed success words (today "Success" and the French "Réussite", seen in a real log), matched on the whole trimmed status, ignoring case and accent form (NFC), and shows a translated word as "Success (Réussite)". Any other word, including "Réussite partielle" or an exception text, stays a problem on purpose. `statusWords` also accepts its own "Success (Réussite)" text, because the page passes it on to `resultWords` and `summaryText`.
- `tools/error-tracer/error-tracer.js` — the page. `?host=`, `?dev=1`, `?demo=1`. After the log is read it does the rule lookup (one query, only when a finding needs it; a failed lookup never hides the log). Log lines are built when a "Log
  lines" block is first opened. Nothing is kept beyond the page session.
- Sample: `samples/error_tracer_demo.json` (seven hand-written made-up logs, Ids `07L000000000001AAA`, example.com, and a top-level `rules` table that the demo lookup reads: one rule found, one not found).
- Tests: `tests/error_tracer_tests.mjs` (includes the GET-only guard: a recording fake fetch that fails on any
  method but GET, and a static scan of the tool's files for write words and trace flag / debug level API names).
- Rules that matter: **GET only. The tool never creates or changes a TraceFlag or DebugLevel** (the guard test fails
  on those names and on `method:`); the steps text tells the person to do it in Setup. Org text only through
  `textContent` / `el()`. The same error is one finding: an `EXCEPTION_THROWN` that is later followed by a
  `FATAL_ERROR` with the same message is folded into it; thrown errors with no fatal error are shown as "may have
  been handled", listed after the problems and never counted in the headline; a rule that fails and the save
  error it causes are one card; a flow step error and the interview error after it are one card. "No errors found"
  always says what the log recorded (`coverage`, from the levels line) and says what it did not record, so "no
  flow errors" is never claimed when Workflow was below Info. The flow pointer is words only ("open Where is it
  used? from the toolbar menu"): no import or link into `tools/flow-usage/`.
- Log layouts. Checked on real logs in a developer org (2026-12-14): a record-triggered flow that fails on a create step and a
  save blocked by a validation rule, saved through the UI API that Lightning pages use and through REST (the Lightning page itself
  was not clicked). 5 of 5 logs read correctly. Confirmed: `FLOW_ELEMENT_ERROR|message|type|name` (type, for example FlowRecordCreate),
  `FLOW_CREATE_INTERVIEW_END|interviewId|flowName`, `FLOW_START_INTERVIEW_END|interviewId|flowName`, `CODE_UNIT_STARTED|[EXTERNAL]|Flow:<Object>`
  and `Validation:<Object>:<15-character record Id>` or `Validation:<Object>:new`. Corrected: `FLOW_START_INTERVIEW_BEGIN` is
  `|interviewId|flowName`, not the org Id (the code takes the last field, so it worked). A real validation-rule block logs
  `VALIDATION_RULE|<ruleId>|<name>`, `VALIDATION_FORMULA|<formula>|<values>` and `VALIDATION_FAIL`, with no `VALIDATION_ERROR`, no
  `DML_BEGIN` and no message text, so the page names the rule, then reads the message from the rule's setup in the org (issue #239) and says where it came from. `VALIDATION_ERROR|message` has still not been
  seen (the page also copes when the rule's message only comes from the save error). Still not checked: the Setup wording in the
  steps, a log with handled errors or partial coverage from a real org, very large logs. Issue #229 follow-ups, now done: `VALIDATION_FORMULA|<formula>|<values>` is read (`parseValidationFormula`: values are the part after the last single `|` when it looks like `Field=value`; `||`, `&&` and continuation lines are fine; an unclear split shows the whole text as the formula; never shortened) and shown as "Rule formula" and "Values when it ran" (`detailLines`, used by the card and the Copy text); a validation with no message says "The log does not include the rule’s error message."; the record Id from `Validation:<Object>:<Id>` (or from a save error's "with id") shows as "Record: <Id> (<Object>)", and `:new` as "a new record that was not saved yet"; a flow error names its flow in "Running at the time" even when the error comes in the bulk phase after the interview ended (only the innermost flow unit, never an Apex error); `<a ...>text</a>` in a message is shown as its text (`stripLinkTags`; other markup stays plain text; the raw "Log lines" are untouched). The log's own clock (user's time zone) is shown only in the folded
  raw lines; cards say "N seconds after the log started" (from the nanosecond field; under 1 ms, "At the start of the log") so the page has one clock. Times from the list ("When", the result fact, Copy text) are the browser's time and always carry "(your time, <zone>)" (`whenText`); the user's own zone is the separate fact "User's time zone". An area the levels line says is too low but that the log itself shows (a `Validation:` code unit, flow events, `DML_BEGIN`) gets `coverage[].partial` and is worded "recorded only in part", never "not recorded". The coverage and cut-off warnings are said once, in the line under the headline (`subline`, labels such as "Validation rules"); Notes keep only one sentence of Setup advice for all missing or partial areas ("To record what is missing, edit the debug level in Setup and set the categories named above (Database, Validation, Workflow) to Info or finer, then repeat the action."; Setup names inside it only), never one note per area, and never restate an area or the cut-off. A quoted message that already ends in . ! or ? gets no extra full stop after the closing quote (`quoted()`). A validation save error takes its record type from an earlier `Validation:` unit only if no other code unit and no `DML_BEGIN` ran since (`valClean`). One label for handled errors: "May have been handled". The list stacks into cards under 640px (CSS `data-label`), Result right after When. A flow code unit
  that names only an object is worded "a flow on Case records" until a FLOW_START_INTERVIEW_BEGIN gives the flow's name. Text with no
  header and no events gets `notLog` and the headline "This does not look like a debug log". When adding native `append`/`replaceChildren`
  calls, never pass null (it becomes the text "null").

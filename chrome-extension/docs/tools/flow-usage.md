<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Where is it used?

## Where is it used? (fifth tool)

A read-only page, `tools/flow-usage/flow-usage.html`, that finds the flows using a field (object + field), or containing a
text or record Id, and shows the step in each flow with what it does (sets / checks / uses); and, when only an object
is picked, the object view ("which flows run when an Account is saved, in order, and which others change or read
Account records"). Links `shared/pack.css` and adds `flow-usage.css`.

- `tools/flow-usage/flow-usage-scan.js` — pure, tested: `scanFlow(metadata, target, {describe})` (async only because relationship
  paths ask `describe(objectApiName)`), with target `{kind: "field", object, field}` or `{kind: "text", text}`. Returns
  `{hits, possible, wholeRecord, records, trigger}`. `records` (`[{element, label, kind, op: get|create|update|delete,
  object, objectKnown}]`) and `trigger` (`{object, triggerType, recordTriggerType}`) do not depend on the target:
  the object view uses them with no re-scan (`recordElements(meta)` gives the same list without describe; scanFlow also
  types loops over related lists). `startInfo(meta)` says how a flow starts (object, trigger, entry filters / formula,
  scheduled and async paths, schedule; for Process Builder, `processType: "Workflow"` and its `processMetadataValues`
  `ObjectType` / `TriggerType`, or the `myVariable_current` variable, give the object). Names: `$Record` and
  `$Record__Prior` are the start object; SObject variables (`objectType`, so Process Builder's `myVariable_current` / `_old`);
  Get Records with `storeOutputAutomatically`; loops and collection steps take their collection's type; transforms their
  `objectType`; `$Setup.<Object>.<Field>`, `$User`. `[0]` and `[$EachItem]` are dropped. Relationship paths use describe
  (`relationshipName` -> `referenceTo`; `Parent:Account` pins a polymorphic type). A step that cannot be followed, a
  polymorphic one that includes the target, or a head that is not known (an untyped SObject variable, `$Record` in a flow
  with no start object) is **possible**, never silently dropped; heads that are plainly not records (`$Flow`, `$Label`,
  strings, formulas, screen fields) are skipped. Actions: `sets` = `inputAssignments[].field` of create/update,
  `assignToReference`, transform `outputFieldApiName`; `checks` = filters, a condition's `leftValueReference`, the start
  `filterFormula`; everything else `uses`. A Create or Update step that saves a whole record variable of the target object (no field assignments) is a **possible**
  hit with `detail` ("saves a whole Account record, so it may set this field"); `wholeRecord` still lists them. A loop over a
  related list (`$Record.Contacts`, `acct.Contacts`) takes the child object from the parent's describe
  (`childRelationships`: relationshipName -> childSObject), so its hits are sure. Hits for one step and field are merged (`refs` lists how it was written). Text and
  Id search walks every string; an Id matches in both forms (`idForms`). Also `plainFlowType`, `buildResults`,
  `summaryLine`, `csvRows` / `csvText` (through `toCsv`, which guards cells starting with = + - @ tab CR; one row per
  step, plus one row per flow that could not be looked inside, with the plain reason in "How sure"). Also `localStamp(d)` (local time, for CSV file names) and `startSearchNotes(pending)` (a new search drops the earlier technical notes; `state.pending` holds notes found while getting ready).
- `tools/flow-usage/flow-usage-object.js` — pure, tested: the object view. `buildObjectView(object, entries, {labelOf, objectLabel, partial})`
  with `entries` `[{def, versionId, versionKind, error?, start?, records?}]` (one per flow) returns `{groups: before / after /
  delete (a flow with any create/update/delete step on the object is in `changes` only, with all its steps; `reads` has flows that change nothing; items in run order, each with `band` low / none / high / off, `orderKnown`; the group has `noOrderCount`), process (Process Builder: `{items}`, not numbered, by label), scheduled, changes, reads, unreadable, pending}`. Matching is by API name only
  (`def.triggerObjectName` from `FlowDefinitionView.TriggerObjectOrEvent.QualifiedApiName`, else the start element's
  object); the label (`triggerObject`) is for showing and never compared. `compareRunOrder` is the one place that
  settles order within one group (rule in its comment, from Salesforce Help "Define the Run Order of Record-Triggered Flows for an Object"):
  active flows with trigger order 1-1000 (lowest first, same number by API name), then active flows with none, then 1001-2000
  (same), then inactive flows (they do not run). Flows with no trigger order really run in order of their **activation date**, which
  the page cannot read, so they are listed by API name (as Flow Trigger Explorer does) and shown as an unnumbered block with a note
  (`noOrderBlockText({above, below})`, which mentions flows above only when flows with order 1-1000 are in the group and flows below only when 1001-2000 ones are; only when a group has two or more; a lone one has a certain place). No created-date read exists any more.
  `RUN_ORDER_RULE` is the Notes wording; `runOrderWords(item)` is the CSV "Run order" cell. The CSV has "Trigger order" (blank when
  none) and "Run order" columns instead of a position. Process Builder (`processType`
  Workflow, `groupOf` -> "process") runs after the save but before the after-save flows, in no promised order: it is
  `view.process`, between before and after on the page and in the CSV ("Process Builder processes", no position).
  `entryConditions` (plain words: "Status
  equals Closed", custom logic as `[A] and ([B] or [C])`, a formula as "has a formula condition", more than 6 as "has N
  conditions"), `pathWords(start, labelOf)` (a scheduled path shows the field's label), `scheduleWords`, `metaWords` (the line under a flow's name: "Scheduled flow: runs daily at 06:00, ..."), `whenWords`, `objectSummary`, `objectCsvRows` / `objectCsvText` /
  `objectCsvFileName` (one row per step, or per flow with none; unreadable flows get a row with the reason). `RUN_ORDER_RULE` and `noOrderBlockText` are in plain wording; `noOrderBlockText` starts "No trigger order set. These flows run ...".
- `tools/flow-usage/flow-usage-places.js` (pure, tested) and `flow-usage-places-read.js` (GET queries only; both are covered by the no-write-verb guard) — the other places that use a CUSTOM field or object, from Salesforce's dependency list (Tooling `MetadataComponentDependency`, the data behind Setup's "Where is this used?"). Read: `coverage(target)` / `covered` / `unreadResult(target)` (`yes` for objects ending `__c`, `__mdt` or `__e` and their custom fields; a standard field or object is `status: "standard"`; any other custom kind (`__b`, `__x`, ...) is `status: "unsupported"` with its own words, not checked live; neither asks Salesforce anything), `splitApiName` (returns `suffix` and `other`), then Tooling lookups: custom object Id (`CustomObject` by DeveloperName and NamespacePrefix, `= null` when none), field Id (`CustomField WHERE TableEnumOrId = '<standard object API name | 01I Id>' AND DeveloperName AND NamespacePrefix`; DeveloperName repeats across objects), then one `SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType, MetadataComponentNamespace FROM MetadataComponentDependency WHERE RefMetadataComponentId = '<00N|01I>' LIMIT 2000` (**`COUNT(Id)` and a filter on `MetadataComponentType = 'StandardEntity'` are refused**); then which object each `CustomField` / `ValidationRule` row is on (`SELECT Id, EntityDefinition.QualifiedApiName, EntityDefinition.Label FROM CustomField|ValidationRule WHERE Id IN (...)`, 200 per query, failure soft: `labelsFailed`) and each `LookupFilter` (`SELECT Id, SourceFieldDefinitionId FROM LookupFilter WHERE Id IN (...)`: `Opportunity.Account` gives the object `Opportunity`; an 01I Id there is left out), and which flow each Flow row is a version of (`SELECT Id, DefinitionId, Definition.DeveloperName FROM Flow WHERE Id IN (...)` on Tooling, soft: names are used when it fails, `flowDefOf`). **Salesforce lists every saved version of a flow as its own Flow row (own 301 Id)**: in a sandbox 113 rows were 12 flows (13 names, because one flow was renamed between versions), so `normalizeRows(rows, flowDefOf)` joins Flow rows by definition Id (else by namespace and name), `versions` counts them ("(N versions)"), and every count, the copy text and the CSV use these distinct items; no other type repeated per version (checked: ApexClass, Layout, ValidationRule, LookupFilter had one row per Id and name). `splitFlows` matches a known flow by definition Id (`id` of the flow list, first 15 characters), API name or name. `readPlaces` never throws: `status` ok / standard / notfound / failed (`auth` for a 401, which keeps its own words). 2,000 rows read = `capped` ("may be incomplete"). Pure: `normalizeRows` (a repeated type + Id once), `kindLabel` (known types in plain words; an unknown type such as `PromptVersion` is split into words, "Prompt version", never dropped), `displayName` (names are bare developer names: a `CustomField` gets `__c` back, a namespace its prefix), `groupItems` (known kinds in a fixed order, unknown after, names sorted), `splitFlows` (flows the flow search listed, matched by label or API name, are left out; the others go under `missedHeading`; only for a field search, an object search has no flow list to compare with), `placesModel(result, target, known)` (lead line, notes, groups; the Setup caveat is always a note and says reports may be missing, because Report rows do appear in a sandbox), `placesLines`, `flowLists(results)` (the flows the flow search found as two lists of names, each flow once, keyed by `flowKey` = namespace + API name; a flow already in the sure list is left out of the possible one), `ticketText({title, flowNames, model})` (the ticket text: "Flows that use it (N):" or "Flows that use it: none found.", then, only when there are any, "Flows that may use it (M):", then "Other places:"; `flowNames` is null, a plain list of names or `flowLists(results)`), `unsupportedText(what, objectName)` (a field on an unsupported object names the object: "Bar__c is on Foo__x, another kind of object, so the other places are not shown. The flow results still cover it."), `placesCsvRows` / `withPlaces` (added under the flow rows of both downloads). Facts seen live (read-only, a sandbox, 2026-12-06): a custom field used by a formula field, a validation rule, an Apex class, an Apex trigger and a Visualforce page returned exactly those five rows; a custom object as the referenced item returned only quick actions in an earlier check (its layouts and Lightning pages did not come back), so the object note says to use the field view; types seen: ApexClass, ApexTrigger, ApexPage, CustomField, CustomObject, FlexiPage, Layout, QuickAction, RestrictionRule, ValidationRule, WebLink, CustomApplication, PromptVersion, StandardEntity, EmailTemplate, Report, CustomTab, Flow. Custom metadata type field and object, and platform event field and object (developer org, 2026-12-07): `CustomObject.DeveloperName` holds the name without `__mdt` / `__e`, `CustomField.TableEnumOrId` is the object's 01I Id, and `MetadataComponentDependency` returned the Apex class that uses each (all four asks). Not checked: big objects, external objects, a package-namespaced field, a field with 2,000 or more uses, other orgs. The page (`loadPlaces`, `maybeDrawPlaces`, `drawPlaces`) reads beside the flows (not for text or Id searches), keeps results per field for the page session in memory only, draws a field's panel only after the flow results are in (they decide which flows are new), or after the flow read failed (`flowsFailed`: then there is no flow list to compare with and Salesforce's flows are ordinary entries), and builds every item with `textContent` (no raw Ids on the page). Demo: `dependencies` in `samples/flow_usage.json` (`Account.Status__c`: 48 places incl. a repeated row, an unknown type, a flow the search did not find; `Contact.Status__c`; `Partner_Account__c`).
- `tools/flow-usage/flow-usage-read.js` — `readFlowList` (one `FlowDefinitionView` SELECT including `TriggerObjectOrEvent.QualifiedApiName`, `TriggerOrder`,
  `HasAsyncAfterCommitPath`; `DurableId` is the 300 flow Id; a column the org rejects by name is dropped and the query repeated, otherwise
  it falls back to the short list), `versionsToRead` (active version of active flows; with `includeInactive` also the
  latest version where it differs; a version Id that is not a 301 Id, as on some installed packages
  (`MktCloud__Name-1`), becomes `versionId: null`), `readFlowVersion` (Tooling `SELECT Id, Metadata FROM Flow WHERE Id = '301...'`,
  one row per call, or Salesforce returns no Metadata), `readVersions` (5 in flight, progress callback, one failure never
  stops the rest, a version already in the cache is not read again), `whyUnreadable`, `resolveContext` (Tooling
  `CustomField` / `CustomObject` by Id).
- `shared/urlcontext.js` — pure: `parseUrlContext(url)` (Setup field and object pages, `/lightning/r/...`,
  `/lightning/o/...`), `contextQuery`, `contextFromParams` (keeps API names and 00N / 01I Ids, drops anything else), `pickByDeveloperName`. `menu.js` passes only `object` and
  `field`, never the address.
- `tools/flow-usage/flow-usage.js` — the page. `?host=`, `?dev=1`, `?demo=1`, plus `object=` and `field=`. Flow contents live in a
  Map for the page session (memory only), shared by the field search and the object view; describes are cached per object.
  Picking an object runs the object view at once (list facts first, then the trigger flows' contents, then the rest, with
  the progress line); picking a field runs the field search; `object=` alone (record page, list view) runs the object view.
  The Flow Builder link needs the validated `?host=` and a 301 version Id, so flows with no usable Id get no link.
- Sample: `samples/flow_usage.json` (written by hand; made-up flows, objects and describes, Ids like
  `301000000000001AAA`; includes a package flow with no contents and one that failed; Account flows for every object-view group (two before-save flows with
  the same trigger order, one with 1200, one inactive, two after-save flows with no trigger order, an async path, Process Builder, a scheduled flow, a loop over `$Record.Contacts`, flows that change and read
  Account) and `Partner_Account__c`, whose label is also "Account"). A test keeps it synthetic.
- Tests: `tests/flow_usage_tests.mjs`, run from `tests/run_tests.mjs` (includes the no-innerHTML, no-storage, no-write guard).
- Real flows seen on a sandbox: the Metadata is full of null keys; references appear as `elementReference`,
  `leftValueReference`, `assignToReference`, `objectFieldReference`, `collectionReference`, `inputReference` and as
  `{!...}` merge fields in formulas, templates and `filterFormula`; polymorphic references look like
  `$Record.Parent:Account.Field`. On that sandbox `TriggerOrder` was empty on every flow and no Process Builder processes existed, so the trigger-order bands
  and the Process Builder wording are from the documented shape, not from live data. On that sandbox the Account and Opportunity groups listed the flows with no trigger order in API-name order (plain character-code order, capitals before lowercase and "_" after capitals, as Flow Trigger Explorer sorts them; `byApiName` does not use `localeCompare`). Not handled: Apex-defined types.
- Rules that matter: GET and SOQL only; org text only through `textContent` / `el()`; match by API name (Ids only to
  open a flow in Flow Builder); the session id is never stored.

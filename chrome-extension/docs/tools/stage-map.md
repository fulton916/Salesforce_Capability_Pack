<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Opportunity stage map

## Opportunity stage map (issue 333)

A read-only page, `tools/stage-map/stage-map.html`, id `stage-map`, section "Records, fields and setup". For an admin who inherits an org: every opportunity stage, its probability and forecast category, and which sales processes and record types use it, in one table, with what needs a look pointed out. GET only, nothing is stored. Desktop widths only; light and dark come from `pack.css`. Files: `stage-map-logic.js` (pure), `-read.js`, `-demo.js`, page `stage-map.js`. Tests: `tests/stage_map_tests.mjs`. The bar: the pack's own matrix page, Compare profiles, permission sets or groups. Sales paths are left out (they would need another `readMetadata` type).

- **Reads** (the newest API version; only a 401 is fatal):
  1. `OpportunityStage`, ordered by `SortOrder`. Without it there is no table and nothing else is read.
  2. `BusinessProcess` where `TableEnumOrId = 'Opportunity'` (the data API; the Tooling object refuses that filter).
  3. For each process, one Tooling query for `Metadata` (one record per query, 5 at a time). `values[].valueName` holds the stage API names with punctuation percent-encoded.
  4. `RecordType` where `SobjectType = 'Opportunity'` (`BusinessProcessId` links it to its process).
  5. Open opportunities: `SELECT StageName, COUNT(Id) n FROM Opportunity WHERE IsClosed = false GROUP BY StageName`. It counts only the opportunities the viewer can see; the page and the CSV column say so.
- **Matching** is by API name (case ignored), never by Id.
- **Table.** One row per stage in sort order, then inactive stages (they have no sort order), then stages found only on open opportunities. Columns: stage label (API name when it differs), Needs a look, open / won / lost, active, probability, forecast category, one per record type (active ones first; "Inactive record type" marked) with its process name, the sales processes that hold the stage, open opportunities. The header row and the stage column stay in view while scrolling. "Sales processes" starts each process on a new line (a very long name, such as 80 characters in wide capitals, takes two). Names are never cut short. No word is split in the record type headers or in the "Open opportunities you can see" header; only an unbroken run of more than 20 characters may break. Long names, long words, capitals or many record types can make the table scroll sideways inside its own box. "Needs a look" is the second column, so it is read without scrolling sideways. In the code, `headPieces` says where a name may break, and these headers hold their words twice (`.size` in `stage-map.css` sets the column's width, `.shown` is what you see), so no width cap on a header cell can split a word.
- **Needs a look**, one entry per problem:
  - "In no sales process": active stages, only when the org has an opportunity sales process, and never when the record types were read and there are none.
  - An inactive stage still on open opportunities, with the count (none: not flagged).
  - A stage on open opportunities that is not in the stage list (deleted): its own row, with the count.
  - "Check this", active stages only, one per stage: won and not 100% or not Closed; lost and not 0% or not Omitted; open and Closed, 100%, Omitted at 50% or more, or Commit (`ForecastCategory` = `Forecast`) below 50%.
- **Failed reads** are named above the table. Their cells say "not checked" or "not read", never blank, "No" or 0, and a row that could not be fully checked says "Not checked: ...". A stage is said to be in no sales process only when every process was read (including each one a record type points to) and every value in it matched a stage; a value that matches none is named. "Nothing needs a look" is shown only when every read succeeded. A record type read that fails leaves one "Record types" column of "not checked".
- **No record types:** the full table without record type columns, and a sentence saying every opportunity offers every active stage. No stage is flagged "In no sales process" or marked "Not checked: whether it is in a sales process", even when a sales process could not be read (it is still named above the table, and the "Sales processes" column still says "not checked"). A record type read that fails is not "no record types": the flag works as usual.
- **Show only stages that need a look** keeps the flagged rows and every row that could not be fully checked ("Not checked: ..."), and says by the switch how many of those there are.
- **Counts.** A name found only on open opportunities is not counted as a stage: the summary names it separately, and the download message counts rows.
- **"Not listed"** is explained above the table whenever the table says it, also with no record types or when they could not be read.
- **CSV:** the rows the table shows, the API name in its own column, "Needs a look" as the last column, then what could not be read. The name ends `_needs-a-look` and `_not-complete` when that applies.
- **Demo** (`?demo=1`, made-up data) answers the page's own queries, so the real reader and rules run. `&case=no-record-types`, `&case=failed-process` and `&case=many-record-types` are linked under "Things to try in this demo". Planted, one each: a stage in no sales process, an inactive stage with open opportunities, a Commit stage at 30%.

### Checked in a developer org (2026-12-23)

- A process's `Metadata` writes `.` as `%2E`, `/` as `%2F`, `,` as `%2C`, `%` as `%25`, and also `( ) + & ' = #` encoded; spaces and `é` are written as they are.
- A deactivated stage is no longer listed in the sales process that held it (Tooling `Metadata` and a metadata retrieve), so its record type cells say "Not listed".
- A deactivated stage has no `SortOrder`.
- Not checked in an org: a stage whose API name differs from its label, a deleted stage on open opportunities, and an org without record types (all covered offline).

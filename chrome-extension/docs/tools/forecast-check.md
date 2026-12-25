<!-- Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
     or distribute this software without written permission. -->

# Forecast setup check

## Forecast setup check (issue 334)

A read-only page, `tools/forecast-check/forecast-check.html`, id `forecast-check`, section "Records, fields and setup". For an admin who looks after forecasting: the setup gaps that make a forecast wrong, where to fix each in Setup, and a CSV. GET only, nothing is stored. Desktop widths only; light and dark come from `pack.css`. Files: `forecast-check-logic.js` (pure), `-read.js`, `-demo.js`, page `forecast-check.js`. Tests: `tests/forecast_check_tests.mjs`. The bar: What breaks if this person leaves?.

- **Reads** (the newest API version; only a 401 is fatal; a short answer, fewer rows than `totalSize`, is a failed read):
  1. `ForecastingType` where `IsActive = true`. The error `INVALID_TYPE` means forecasting is off; nothing else is then read.
  2. Tooling `ForecastingSettings` (`IsForecastsEnabled`, `Metadata`): month or quarter (`globalForecastRangeSettings.periodType`), quotas on or off (`globalQuotasSettings.showQuotas`).
  3. `User` where `ForecastEnabled = true` (inactive ones included); `UserRole` where `PortalType = 'None'`; `Territory2` of an active model and `UserTerritory2Association` (only with an active territory type). Forecast managers not among those users are read by Id.
  4. Quotas, only when a type shows quotas: `UserPermissionAccess.PermissionsViewAllForecasts`, the current `Period` of the org's period type, then `ForecastingQuota` by that period's literal Id (only with View All Forecasts).
  5. The type and quota queries each select one territory field. A type query that fails with `INVALID_FIELD` is run again without that field. The quota query is run again without its field only when no active type is a territory type (`RoleType` Y); with one, the quotas are "not checked", so no territory member is listed as having no quota. If a territory type came from the field-less type query, its model is unknown and the territories are "not checked" too. A second failure makes a query unreadable.
- **The five checks:** roles with no forecast manager (a role type is active; only roles with at least one non-portal role below them; forecasters in the role, or only below it, worded differently); inactive forecast managers of roles and territories; inactive users with `ForecastEnabled`; active forecast users with no quota for the current period (per type that shows quotas; role types per user, territory types per territory membership; one row per user); territories of a territory type's model with no forecast manager (same two wordings). Territories with no forecast users in or below them are not listed. A territory type "of the old kind" (`RoleType` other than R or Y) is named as not checked.
- **Roles with nothing below** roll up to the manager above, so they are never listed as having no manager. A top-level role with nothing below it is not judged. The territory rule has no such limit.
- **Fixes can be done as worded.** A forecast manager must be an active, forecast-enabled person in that role or territory. When there is none, the fix says to put or enable one there first (roles: Enable Users; territories: add the person and turn on Allow Forecasting); when that could not be read, it says what to do if there is nobody to choose. A row that says to choose a new manager says where (Forecasts Hierarchy, or the territory's page). A person with no role is not offered Enable Users, which is per role. The quota fix names the Manage Quotas permission. An inactive manager on a role with nothing below is fixed by unticking Allow Forecasting (Setup has no Edit Manager there).
- **Inactive users' rows** say when they could not check whether the person is a forecast manager (types, roles or territories not read).
- **CSV columns:** Check, Name, Username, Kind (Role, Territory, User), Role or territory (its name; for a user their role name or "no role"), What is wrong, Where to fix it in Setup. Rows that are not findings use only Check and What is wrong.
- **Not checked, said on the page:** quota amounts, product family and forecast group quotas, other periods, delegated managers, whether each manager is still in that role or territory, opportunity owners who are not allowed to forecast, adjustments, app and tab access, opportunity setup, portal roles, inactive types and models, and users the viewer cannot see.
- **States.** Each check is checked, partial, "not checked" (a read failed, or the viewer cannot see it) or "not used" (no active type of that kind, quotas switched off, no territories in the model). "Nothing to fix" only when every part of every check ran, with one exception: when one kind of forecast type (role-based or territory) is simply not active, the headline says "Nothing to fix" and names the kind that was not checked. When the users were read and no active one is allowed to forecast, the headline says so and where to turn it on, never "Nothing to fix". No active type at all, quotas switched off, no territories in the model, a failed read or no View All Forecasts never give it. The CSV name ends `_not-complete` only for "not checked", not for "not used". In the CSV a check whose state is "checked" and found nothing has its own row, "None found."; a partial, not checked or not used check has none.
- **Links** (never in the demo, only with a Salesforce host): a user's Setup page, Territory Models, Forecasts Hierarchy (`/lightning/setup/Forecasting3Role/home`), Forecasts Quotas (`Forecasting3Quota`) and, on the forecasting-off message, Forecasts Settings (`Forecasting3Settings`).
- **Demo** (`?demo=1`, made-up data) answers the page's own queries. `&case=forecasting-off`, `no-view-all`, `failed-read` and `no-territory-type` are linked under "Things to try in this demo".

### Measured in a developer org (2026-12-25)

- Forecasting off: `ForecastingType`, `ForecastingQuota` and `ForecastingOwnerAdjustment` answer 400 `INVALID_TYPE`. On: types read 200 for every viewer tried, even with no forecast access.
- Without View All Forecasts the quota query answers 200 with rows silently missing (only the viewer's own, or a manager's direct reports). Manage Quotas does not change that. `UserPermissionAccess` was readable in every state.
- Users, roles, territories and territory memberships gave such a viewer the same counts as an admin.
- A semi-join on `Period` in the quota query returned no rows with no error. `Period.IsForecastPeriod` stayed true for months in a quarterly org. After switching periods, old quotas stay: match on `PeriodId`, never on `StartDate`.
- Deactivating a user keeps `ForecastEnabled`, the role, `UserRole.ForecastUserId` and role quotas; it clears `Territory2.ForecastUserId`, removes territory memberships and deletes territory quotas. Unticking `ForecastEnabled` clears the role's forecast manager.
- A forecast manager must be allowed to forecast and be in that role or territory, so "manager not allowed to forecast" cannot be saved.
- In Setup > Forecasts Hierarchy, a role with no roles below it has only Enable Users, no Assign or Edit Manager link, even when the API has a `ForecastUserId` on it. Its people roll up to the manager above.
- The three `Forecasting3...` Setup addresses above load.

### Not measured

- Forecast types other than one role and one territory revenue type: quantity, product family, split and forecast group types.
- The checks in a quarterly org (quota storage only was measured there).
- Territory quota visibility without View All Forecasts beyond one short wait.
- Delegated forecast managers; moving a forecast manager to another role.
- The Tooling settings read while forecasting is off, or without View Setup.
- The Setup paths in the "where to fix it" words come from Salesforce help and were not all clicked through.
- Salesforce shows periods under names such as "December FY 2026" (`Period.FullyQualifiedLabel`). The page does not read that field; it names the period by its month or dates.
- A viewer whose org limits which users they can see.
- An org without Sales Territories: whether `ForecastingType.Territory2ModelId` and `ForecastingQuota.Territory2Id` are missing there, and whether Salesforce then answers `INVALID_FIELD`. The retry is covered offline only.

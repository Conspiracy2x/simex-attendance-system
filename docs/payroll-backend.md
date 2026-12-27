# Site Office payroll backend

The owner authorized Codex to prepare and test database migrations. The owner applies production SQL manually in the Supabase SQL Editor. Migration files live in `supabase/migrations/`, and the standalone baseline comes from the archived `drizzle/migrations/` history. Keep the reference workbook outside Git.

## Reference workbook

- Staff uses a monthly base, with 30 days in several absence and food formulas, 240 hours for an hourly reference rate and eight hours in the per-hour calculation. The Salary column already includes the absence deduction. Gross includes food, mobile and other allowances. The advance reduces payable.
- Opt. and Worker base salary on recorded hours multiplied by the applicable rate. Worker formulas use both 240-hour and 360-hour divisors despite a common column heading. Confirm each worker's divisor and recurring allowances before carrying settings forward.
- Data provides supplementary names, designations, rates and dated hours. Summary totals reconcile source worksheets. Project-level summary amounts require an explicit allocation mapping and approval. Neither sheet creates an extra payroll liability or attendance record.
- Preserve raw historical evidence and source coordinates. Never execute formulas or follow workbook links. Flag formula errors, missing caches and differences between line items, hours and totals. Require review of cached figures before historical import.

The Staff and Opt. totals reconcile after rounding each row to poisha. The Worker total reconciles when the original cell values are summed before rounding, but differs when each row is rounded first. Keep that difference visible in historical review.

## Schema and authorization

Use private payroll relations and existing employee, site and auth UUIDs. Store Dhaka business dates, integer poisha and exact rate inputs. Serialize large integers as decimal strings at the API boundary. Derive actor and timestamps from the authenticated session.

| Entity | Required relationships and constraints |
| --- | --- |
| Grants | User, site, capability, grant actor and time. Unique by user, site and capability. Developer-only management. |
| Salary revisions | Employee, site, effective date, category, basis, basic and custom rates, monthly days/minutes, daily minutes and allowances. Append revisions; index employee and effective date. |
| Policies | Site and effective date, leave/holiday/absence rules, payable-hour rules, overtime eligibility, approval requirements and rates, rounding, confirmed by and at. Require the confirmed policy version before approval. |
| Period and liability | Site/month generation status, globally unique employee/month liability, approval revision, source and status. Preserve historical sites and allocate project costs separately from payable. |
| Snapshot | Immutable approval revision with salary and policy versions, attendance/correction evidence, working days, leave, overtime, advances, adjustments, allocations, calculation version and exact outputs. Keep actual, regular, policy-eligible and payable minutes separate. |
| Adjustments | Employee, site, month, type, amount, reason, actor, approval and stable idempotency identifier. Separate recurring rules from applied line items. Use uniqueness on source and liability to prevent repeated deductions. |
| Advances | Issue date/site/employee, original amount, reason and actor. Schedule partial repayments by month. Lock before posting; unique repayment IDs and nonnegative balances. |
| Payments | Append-only installments with liability, date, method, amount, reference, notes, actor and stable idempotency key. Enforce unique references within the configured scope. Append authorized reversals with reasons. |
| Allocations | Liability revision, project/site, percentage, fixed amount or approved time weight. Enforce unique project per revision and totals equal to the configured expense basis. |
| Import history | File fingerprint, mode, actor, site/month, row origins, explicit mappings and name confirmations, reconciliation decisions and outcomes. Enforce current salary and historical duplicate rules. Avoid storing full original workbooks. |
| Audit | Append-only events for permissions, revisions, imports, generation, adjustments, advances, approvals, payments and exports. Separate restricted payroll audits from attendance-only audit views. |

Enforce salary action and site authorization in all RPCs and report paths. Capabilities cover view, structures, import, advances, adjustments, generation, approval, payments, reports and export. Active Developers have full salary access. Admins and Managers need explicit grants and site access. Revoke anonymous and public access and direct writes; qualify relation names with explicit function search paths. Historical access follows authorized historical payroll sites. Keep private reports behind authorization, with account-scoped client caching cleared on sign-out or access change.

## Backend operations and acceptance criteria

1. **Access and reads.** Return capabilities and sites derived from the current session. Enable salary navigation and the profile tab after authorization. Paginate/filter dashboard and report reads by month, site, team and category. Recheck report downloads and store sensitive exports privately.
2. **Draft calculation.** Reuse the existing attendance calculation rules for verified confirmed attendance, approved corrections, leave and holidays. Keep input evidence and pending issues. Resolve worker/site history for each date and retrieve attendance in indexed batches. Salary estimates may refresh on attendance changes. Approved liability rows remain unchanged. The existing attendance RPC filters confirmed records and merges corrections, but payroll must also verify source evidence and historical site boundaries.
3. **Approval.** Lock the employee/month row and the affected advances. Validate the revision and input fingerprint, complete date coverage, confirmed policy and unresolved issues. Create the immutable snapshot, post advance deductions once, record the approval and transition state atomically. Subsequent changes use an approved, audited revision or adjustment that accounts for payments already made.
4. **Payments.** Lock the approved liability and record only the full outstanding amount. Repeated identical submissions return the same payment. Historical partial payments and reversals remain readable.
5. **Historical import.** Validate mappings, employee matches and cache review at commit. Enforce uniqueness before writing, preserve approved payroll, and keep imported hours as historical evidence outside attendance records. Structure imports append effective-dated revisions.
6. **Exports and profile.** Read immutable snapshots and approved ledger history for salary slips and historical reports. Label estimates separately. Keep report access site-scoped and style Excel/PDF output with SIMEX branding and Dhaka dates.

Before enabling production, test anonymous/direct API access, all grants, revoked/suspended accounts, cross-site transfers, duplicate generation, simultaneous approval/payment retries and rollback of failed writes. Management must approve calculation and overtime policy. The attendance overtime threshold is an eligibility input and requires a separate payroll policy decision.


## Deployment and verification

1. Run `npm test -- --run src/test/payroll-database.test.ts` for the synthetic PostgreSQL suite. This initializes its own PostgreSQL instance and applies the standalone baseline and payroll migration with simulated Supabase roles. Repeat on an isolated Supabase stack to verify JWT, PostgREST and production-equivalent deployment settings. On a clean local stack apply the migrations in `supabase/migrations/` in filename order. Follow the [standalone deployment runbook](supabase-migration.md) for the fresh destination. For an established deployment, inspect its ledger and baseline objects first.
2. Review the staged change and effective REST schema. Obtain explicit owner approval before applying the payroll migration to production. Never replay the Drizzle baseline against the existing project or reset it. Record the additive migration in the Supabase migration ledger.
3. The server calculation uses the existing verified auth middleware and server-only Supabase credential. Ensure that credential is configured only on the server. Browser RPC types are in `src/integrations/supabase/payroll-database.ts` so the managed baseline client types can still be regenerated independently.
4. Create a draft payroll policy and have management confirm it in the app before approval. Attendance and transfer history assign one site to each workday. A date with verified attendance at multiple sites requires review before approval.


### Consolidation, amendments and reports

- The full filtered roster is traversed using an employee UUID cursor, independent of the visible page. The app sends batches of up to 20 employees with at most four calculations in flight per batch. Each successful draft is independent, and identical repeats keep the same liability and revision.
- Verified work records and approved corrections establish the work site. Otherwise the transfer history provides the site as of the Dhaka date. The first applicable site anchors a new liability. A day uses its site's effective attendance and payroll policies and local salary revision. If the destination has no effective revision, it carries forward the last applicable revision in the month. A missing starting revision, unresolved attendance, same-day multi-site evidence, or an unconfirmed participating policy blocks approval.
- There is one liability per employee/month. Calculation, full history, approval, amendments and payments require the applicable capability across contributing sites. Salary summary and twelve-month reports count a liability at its anchor site; an explicitly selected employee can retrieve the same protected record from a contributing site. Project registers report only the selected project's authorized expense lines.
- The default allocation sums daily gross earnings and site allowances by project. A reviewed fixed, proportional or hours-based allocation can override it. Deduction amendments leave the prior gross allocation intact. Additional allowances use the frozen percentage/hour weights or add a fixed expense to a selected approved project or contributing site. Largest-remainder rounding preserves the total to one poisha. Each amendment creates a snapshot and preserves payment history; revised net may never fall below net recorded payments.
- Registers in the workspace include monthly and category summaries, working minutes, overtime, advances and repayments, allowances, deductions, payment history and twelve-month history. Existing project allocations and amendment snapshots remain available to the backend for financial traceability. A report grant is required for reads, and exports additionally require export permission. Excel preserves exact amounts and the browser can print reports and individual salary slips as PDF.
- The import screen generates empty salary structure and history workbooks from the supported column definitions, with instructions on a separate sheet.

## Production gate and rollback

1. **Read-only inventory.** Use an authorized connection to the existing project to compare its migration ledger and public schema with the repository. Inspect `supabase_migrations.schema_migrations` (if present), the existing Drizzle ledger, and the attendance, employee, transfer, overtime, leave, policy and account relations. Check column types, constraints, grants and function signatures. Use `to_regclass` and system catalogs first so an absent ledger is reported without changing it. Resolve ledger discrepancies under explicit approval. Never replay the four Drizzle migrations against the existing project.
2. **Isolated verification.** Verify Auth, JWT, PostgREST, RLS and concurrency against synthetic data. On an isolated copy of the deployed schema, dry-run the additive migration and verify API schema visibility. Keep `payroll_private` outside the exposed schemas. Verify the browser bundle contains no service-role credential or payroll storage call. Confirm the server has the existing service-role credential through secret configuration.
3. **Deploy only with approval.** Take a backup or verify an available restore point. Confirm the migration applies once to the expected baseline and record it in the existing migration ledger. Deploy the matching application after the migration, then verify attendance, scoped payroll reads and blocked draft approvals. Management confirms the applicable policies separately.
4. **Rollback without losing payroll.** Restore the prior application version to disable the payroll UI. If API access must also be suspended, use an approved follow-up migration to revoke execution of the payroll RPCs, including the service-only calculation endpoint. Keep payroll tables, snapshots, payments, audit and migration history in place. Restore execution through a reviewed forward fix. A whole-database restore is an incident decision because it can roll back attendance or payments recorded since the restore point.

### Reproduce isolated API and browser checks

Place Supabase Auth 2.199.0 (the `gotrue` binary and its bundled migrations) and PostgREST 16.7 in an absolute test-tools directory outside the checkout, and install `embedded-postgres@17.12.0-beta.19` there with npm. The harness creates disposable PostgreSQL data and binds HTTP and database listeners to loopback. It generates synthetic secrets and accounts and uses schema-only fixture storage metadata.

From the repository root, run `SIMEX_PAYROLL_TOOL_DIR=/absolute/test-tools node scripts/payroll-staging-smoke.mjs`. For the signed-in browser checks, also set `SIMEX_STAGE_BROWSER=1` and `SIMEX_PAYROLL_CHROMIUM` to a local Chromium executable. Python needs Playwright and openpyxl. The checks cover native Auth sign-in, signed JWTs, PostgREST grants and RLS, QR attendance round-trip, concurrent drafts/payments/advance deductions, a 1,200-worker roster, and payroll pages at 360 and 1440 px. Console output and browser captures contain synthetic data only.

To exercise the migration ledger as well, set `SIMEX_STAGE_SUPABASE_CLI` to the installed Supabase CLI executable. The harness applies both migrations over loopback, checks the recorded versions, and runs a repeat dry-run. It also verifies Developer bootstrap, staff invitation and approval, GPS rejection, private photo metadata RLS, and team and individual attendance receipts. Storage metadata is synthetic. Verify actual photo uploads and signed downloads against a dedicated Storage service before live rollout.

### Read-only hosted inventory

With an authorized database connection, open a read-only transaction and inspect the catalogs before planning deployment. Check ledger existence first with `to_regclass('supabase_migrations.schema_migrations')` and `to_regclass('drizzle.__drizzle_migrations')`. If a ledger exists, read its versions and compare them with repository migrations. Inventory the expected attendance tables and functions with `information_schema.columns` and `pg_catalog.pg_proc`, and inspect relation policies with `pg_policies`. End the inspection with `ROLLBACK`. A denied read is a deployment blocker until an authorized project administrator can reconcile the hosted baseline.

## Using the payroll workspace

- Start in Overview and select a payroll month. The estimate totals saved drafts. Historical Salary shows imported net pay and employee count separately. Open the summary to see the historical roster for that site. Advance totals show advances issued in the selected month and require report access.
- Use Employee Salaries to set up agreed rates or import an Excel workbook. The preview can correct employee matches, column mappings and individual salary structure rows before confirmation. Changing column mappings reloads the same workbook and starts a fresh match review.
- Monthly Salary shows the current employee’s checklist, saved calculation and issues to resolve. Drafts are saved by employee and month. To resume, return to the month and select Pending approvals. An authorized approver can finalize the reviewed revision. Record adjustments and repayments in Monthly Salary. **Mark as paid** records the remaining finalized balance and leaves prior payment records in the history.
- The Salary tab on an employee profile separates the current structure and month from history. Use a month link to open its payroll and available salary slip. Reports keep the existing export permissions and display expandable records on smaller screens.


### Reviewing Excel imports

- Review matched, unmatched, invalid and ready rows before saving salary structures or history. Matching and error filters can overlap. Salary imports start in full-review mode. Use **Import valid rows only** or exclude rows explicitly to import a subset.
- To create an employee from an unmatched salary row, first check the suggested matches. If there are none, review the name, assign a unique employee code, select an employment type and save the profile. This saves the employee immediately under the site's existing employee permissions. The salary is saved separately when you confirm the import.
- Use **Download skipped rows** for workbook row references, employee names, codes and reasons. For a follow-up salary import, prepare a workbook containing only the corrected skipped rows. Existing payroll permissions, workbook fingerprint checks and database uniqueness constraints still apply.


### Historical attendance and salary comparison

In Site Office, choose **Import historical attendance** from the Attendance page or Salary & Payroll → Employee Salaries. Pick the site and completed month. Upload daily rows with durations or exact shift times, or a worksheet with dates across its columns. For the Sylhet workbook, use the Worker Attendance sheet for the selected month. Its daily columns are worked hours. Blank daily cells are skipped, and monthly overtime is never assigned to individual days automatically. A capped regular day is optional and puts any excess into additional hours for review.

Active, email-verified Developers and expressly authorized Admins and Managers can use **Manual attendance** for employees at a permitted work location. Manual entry does not require location access. For today, enter completed shift times or approved leave in Site Office. Live individual, team and QR attendance continue to require valid GPS. For a past date, use documented times or durations. Enter a reason and review before saving. The site’s effective schedule classifies regular, additional and overtime minutes from the entered intervals. Salary viewers can request a read-only daily estimate after checking an unsaved entry. Use Corrections for an existing day. The new route rejects project allocation, reversal and complex amendment writes while keeping historical records available.

Check and review the rows before saving. The import requires the site's salary import permission. Only a user with payroll approval permission can record that management already approved the imported daily overtime. Other overtime follows the existing policy and approval records. Live attendance and corrections take precedence if they later overlap a historical record. The importer and payroll store enforce the existing approved and paid locks, and payroll keeps one liability per employee and month.

Use **Test checked upload** to calculate from the selected upload without saving. Use **Preview saved hours** for a read-only recalculation or **Generate draft payroll** to save a draft. An optional monthly payable amount can be compared with the new calculation. Comparison amounts and payroll archives do not become new payments or replace salary structures.

## Overtime eligibility policy from 26 December 2026

See [salary eligibility and manual rollout](salary-eligibility-rollout.md) for assignment, calendar-day proration, explicit overtime and absence review, and database verification.

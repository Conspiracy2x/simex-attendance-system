<!-- LOVABLE:BEGIN -->

> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

These notes preserve compatibility with the existing Lovable integration.
Codex is the primary frontend and backend tool. Lovable tooling and its demo backend remain available separately.

- **Database.** The owner authorized Codex to prepare and maintain database migrations directly on December 9, 2026. This supersedes the previous Lovable-managed migration restriction. Use the version-controlled Supabase workflow below.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep any optional Lovable gateway keys server-only.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Use the relevant provider secret store. Keep secret values outside Git.

<!-- LOVABLE:END -->

## Project rules

- Access rules live in `src/lib/access.ts` as pure functions, tested in `src/test/access.test.ts`; guards and screens call them. Why: one tested source for who sees what.
- `src/routes/_authenticated.tsx` is the only gate and runs client-side (`ssr: false`) because the session is browser-held; it puts `access` in route context. Why: no per-page session checks.
- Account, role and invitation changes go through the database functions (`manage_account`, `create_invitation`, `revoke_invitation`), never direct table writes. Why: they enforce Developer-only access and write the audit history.
- Brand name, wordmark and logo come from `src/lib/branding.ts`; colours from tokens in `src/styles.css`. Why: the official logo must be swappable in one place.
- Import what a file uses from `react` explicitly; never rely on a global `React`. Why: a global value reference fails the typecheck (TS2686).
- Attendance calculations (lateness, worked time, overtime, eligibility, day status) are pure functions in `src/lib/attendance-rules.ts`, tested in `src/test/attendance-rules.test.ts`; the `submit_attendance` database function mirrors the eligibility rules. Why: screens, reports and the server must agree.
- Live attendance is written only by the `submit_attendance` database function (boundary, photo age, duplicates, server timestamp); no table grants allow direct attendance writes. Why: trusted timestamps and atomic group submissions.
- Site Office reads go through `src/lib/site-office.ts`; lists that can exceed 1,000 rows use its paged reader, and per-day attendance comes from the `attendance_days` function (corrections already applied). Why: one request returns at most 1,000 rows.
- Site Office pages live under `src/routes/_authenticated/site-office.*.tsx` and get the selected site from `src/components/site-office/context.tsx` via `WithSite`. Why: one site selector for every page.
- Every time shown to people is 12-hour Bangladesh time through `formatClock`, `formatClockText` or `formatInstant` in `src/lib/attendance-rules.ts`; time inputs use `TimeField`, never `type="time"` or `toLocaleTimeString`. Why: the owner wants AM/PM everywhere regardless of the device's locale.
- The attendance event comes from `sessionInfo` (clock + site schedule); the Attendance page pins it once a capture starts and offers other events only through its exception option. Why: sessions switch automatically without altering a capture in progress.
- Attendance uses the account-keyed `SubmitQueueProvider` in the authenticated layout; `src/lib/attendance-queue.ts` persists provisional jobs and photo blobs before `useSubmitQueue` uploads and calls `submit_attendance`. Never refresh saved evidence timestamps on retry; reconcile interrupted confirmations by client reference. Why: pending work survives navigation/reloads without fabricated attendance or crossing accounts.
- Per-worker day facts and list filters live in `src/lib/day-breakdown.ts` and reach screens through `useDayBoard`; dashboard numbers and the Daily attendance lists both use them. Why: a number and the list behind it must match.
- Shared Site Office lists are read with the hooks in `src/components/site-office/queries.ts`; after attendance changes call `refreshAttendance`, not a full invalidation. Why: avoids re-reading workers and teams on every submission.
- Signed-in screens are checked with a Playwright script that stubs the backend with made-up workers; never insert test workers into the real database. Why: the owner forbade fake employees in production.

- Attendance method and team controls only select; the explicit Continue action starts the capture and locks the event. Why: changing a selection must not unexpectedly advance the workflow.
- Whether attendance may be recorded is decided by `locationVerdict` in `src/lib/geo.ts`, reached through `useLocationGate`; every live Site Office attendance method disables recording unless `gate.ok`, and `submit_attendance` repeats the checks. There is no exception route. Why: location is mandatory for live Site Office attendance.
- QR attendance is mode `qr` sent through `useSubmitQueue` one worker per job with no photographs; the camera lives in `qr-scanner.tsx` and scan rules in `qr-attendance.tsx`. Why: QR must share the same validation, queue and history as other methods.
- The site map draws with Leaflet and OpenStreetMap tiles; place search goes through the signed-in server function in `src/lib/places.functions.ts` (Geoapify on standalone). Why: the search key must stay on the server.
- Worker QR images and printable cards come from `src/lib/qr-print.ts` and encode only `qr_token`. Why: codes must stay stable and hold no personal details.
- Scan audio lives in `src/lib/scan-sound.ts` and is unlocked by the Start scanning or sound-toggle tap. Why: phones block audio started only by camera callbacks.
- Phone dialogs and sheets share viewport-bounded scrolling and touch-sized close controls; attendance actions stay in document flow. Why: long labels, warnings and safe areas must not obscure controls or lists.
- Site deletion uses `delete_site`; it refuses operational history, cleans unused setup and assignments, and audits the deletion. Why: deleting a site must never erase attendance or orphan manager assignments.

## Browser-based development workflow

- The owner uses Codex through the browser. Prepare and verify changes in the workspace for manual handoff. The owner handles GitHub updates and deployments.
- Do not automatically commit, push, merge, open pull requests, or deploy code. Leave verified changes in the working tree for the owner.
- The owner manually runs production SQL in the Supabase SQL Editor. Do not automatically apply production migrations or change the production migration ledger.

## Repository workflow

- GitHub is the source of truth. Work on `main` in the [development fork](https://github.com/Conspiracy2x/simex-attendance-system). The [upstream repository](https://github.com/boop-lama/simex-attendance-system) remains primary and receives changes through reviewed pull requests.
- Before each development task, check the working tree, fetch both remotes, and compare `origin/main` with `upstream/main`. Report any divergence or update the owner needs to make. Preserve local changes and published history.
- Keep the project compatible with Lovable, Codex and standard local development. Preserve the existing stack, generated integrations, deployment setup, and useful documentation. See [README.md](README.md), [route conventions](src/routes/README.md), and [roadmap.md](roadmap.md).

## Architecture and verification

- The app uses React, TypeScript, TanStack Start and Router for file-based routes, TanStack Query for remote data, Tailwind and Radix UI for presentation, and Vite with the Lovable preset and Nitro for the build. Preserve the preset and generated route tree. Site Office and Head Office are active. Factory is reserved for future development.
- Attendance production targets standalone Supabase project `cqbxzaglyayavlyjekny` and Vercel. Supabase supplies native email/password Auth, PostgreSQL, RPCs, and Storage. The existing Lovable Cloud project is demo-only and must be preserved. Review `drizzle/migrations/`, its journal and schema, `supabase/config.toml`, and `src/integrations/supabase/` before proposing backend changes. Preserve the existing backend, Auth settings, bucket, grant boundaries, RLS, and production data.
- Review existing schema and constraints before proposing database changes. Preserve the standalone baseline and original Drizzle journal as historical provenance. Avoid replaying Drizzle separately or applying the fresh baseline over existing data. Keep credentials, employee data, and production evidence out of Git. See [the standalone runbook](docs/supabase-migration.md).
- For a reproducible install, use `bun install --frozen-lockfile` against `bun.lock`. Run `npm run build`, `npm run lint`, `npm exec -- tsc --noEmit`, and `npm test`. Report baseline failures separately. Use synthetic fixtures and a mocked or isolated backend for browser testing.
- Design for phones first and verify tablet and desktop widths. Use existing SIMEX tokens, touch-sized controls, simple navigation, and bounded scrolling for overlays. Check waiting, error, reconnect, and empty states on unstable connections.

## Manual Supabase migrations

- Put every required SQL migration in `supabase/migrations/` as a versioned file. Coordinate schema metadata and generated types with the change. Rehearse the migration in an isolated environment before handing it off and report the actual test results.
- At the end of every task that adds migrations, give the owner the complete SQL for each migration in copyable `sql` code blocks, with filenames, prerequisites and exact execution order. Include the steps to run them manually through the Supabase SQL Editor in the correct project. For a task without a migration, state that no SQL is required.
- Provide copyable read-only preflight and post-execution SQL. Identify the expected migration versions and schema state before starting, and the expected schema, access controls and data checks after execution. Pause the manual rollout if the project, ledger or schema differs from the expected starting state.
- Provide instructions for manually synchronizing migration history after SQL Editor execution. Verify that the SQL took effect first, use the canonical version from each migration filename, and check the history before and after reconciliation. Include guarded, copyable SQL when reconciliation is done in the SQL Editor. Preserve existing ledger entries and avoid marking migrations applied before verification or replaying their SQL just to record them.

## Site Office business rules

- Staff sign in through native Supabase email/password. Lovable previews use the same staff login. Registration is invite-only, with email verification and Developer approval before account access. Only Developers have implicit department access. Admins and Managers need explicit department grants. Site Office Managers also need site assignments. Keep route guards and database enforcement aligned for all reads, writes and Storage.
- Bangladesh time is the source for calendar days. Display times in 12-hour AM/PM format. The default schedule is 6:30 AM for morning attendance to open, 7:00 AM for first shift start, 12:00 PM for first checkout, 1:30 PM for afternoon attendance to open, 2:00 PM for second shift start, and 5:00 PM for final checkout. For Site Office defaults effective 26 December 2026, Day Shift overtime starts at 5:00 PM and Night Shift overtime at 4:00 AM. Preserve earlier effective schedules, site-specific policies and the independent Head Office schedule. Preserve configurable schedules, grace periods, calculation methods, and policy history.
- Automatically select the session from the site schedule and pin it when capture starts. Keep schedule exceptions inside the established workflow and subject to the same location requirements. Preserve the configured calculations for lateness, early departure, worked time and overtime.
- Require a valid, sufficiently accurate and recent location inside the active site's boundary for team, custom-group, individual and QR attendance, including provisional offline captures. Block recording when GPS is unavailable, invalid or outside the boundary. Preserve capture evidence and server-issued confirmation times on sync.
- Use team-first photographic attendance for large crews. A shared group photo belongs to the batch, with a separate attendance record per worker. Compress photos on-device before upload. Any authorized retention workflow must delete only eligible photo objects while preserving attendance records, worked hours, overtime, audit history, and photo metadata. Keep retention configurable and preserve holds.
- Site Managers can add, edit, transfer and activate or deactivate employees within their site access. Only active Developers and Admins may archive, restore or permanently delete employees. Permanent deletion requires the guarded, audited employee lifecycle RPC and refuses any related attendance, payroll, transfer or protected record. Archived employees stay out of live attendance while their historical attendance and payroll remain available.
- Employee imports are scoped to the selected site. Normalize employment type aliases to `permanent`, `contract`, `daily`, or `temporary`. Match team names by case and whitespace normalization. Require explicit confirmation before creating missing teams through the existing site-scoped permissions. Use the stable spelling and existing unique key for concurrent imports. Blank or Unassigned team values save a null team ID. Keep employee workbook edits local until confirmation, preserve existing records, and report partial results. Show matched, unmatched, invalid and ready row counts in employee and salary previews. Keep review decisions keyed by workbook row across filters and pages. Salary imports may create a missing employee only after an explicit profile save under existing site permissions. Use the payroll import RPC for the separate salary confirmation, and provide skipped-row reports without salary amounts.

## Site Office payroll

- Manual attendance never requests location or writes GPS evidence in either department. Active, email-verified Developers have automatic access. Admins and Managers need an explicit Manual Attendance grant for the work location and must retain their existing site and department access. A same-day Site Office entry still requires completed shift times or approved leave. A past-date entry can use documented shift times or durations without GPS. Always capture the reason and author. Prevent duplicate employee-days, and give live records or approved corrections precedence. Use the effective site schedule to classify worked time and preserve the separate live GPS and photo workflow.
- Store reviewed imports of historical working hours separately from live attendance. Excel imports accept only dates before today in Asia/Dhaka, including completed days in the current month. Review overtime through its existing approval workflow. Use one record per employee and day, refuse overlap with live records and corrections, and keep expense comparisons separate from liabilities. Payroll uses reported durations without creating punch timestamps, photos or GPS evidence. Preserve ordinary overtime approval and payroll locking.
- Keep salary access action- and site-specific. Only active Developers have implicit payroll access. Enable salary routes, employee profile tabs, exports and writes only after backend authorization is in place.
- Follow [payroll backend requirements](docs/payroll-backend.md) for database interfaces and staging verification. Keep the reference workbook and employee salary data outside Git. Use blank templates and synthetic fixtures in the repository.
- Keep money in integer poisha and durations in minutes. From 26 December 2026, explicit overtime eligibility selects hourly or fixed monthly salary per work date. Hourly overtime requires approval and pays at the normal rate. Calendar-day fixed salary preserves authorized leave; unauthorized absence deductions require an audited decision. See [salary eligibility and rollout](docs/salary-eligibility-rollout.md). Use the payroll calculation helpers and existing attendance rules. Preserve effective-dated salary and policy revisions, approved snapshots, and one liability per employee and month across sites.

- Bulk payroll uses the full filtered server roster with a stable UUID cursor and bounded batches. Replaying identical inputs returns the same draft revision.
- Resolve payroll days across sites using verified attendance and effective transfer history. Require the action capability at every contributing site; hold same-day multi-site evidence or unconfirmed policies for review. Keep one employee-month liability and report project expenses independently.
- Preserve approved snapshots, stored allocations and payment history. New payments must settle the remaining finalized balance. Project allocation, payment reversal and complex amendment writes are retired from the application. Apply report and export permissions independently.

## Head Office

- Head Office is a non-geographic work location in the shared directory. Reuse employee identities, transfers, effective-dated policies, reviewed attendance, payroll and audit records. Department access alone does not grant payroll access.
- Record Head Office attendance only through its department-scoped RPC. The RPC records the actor, entry source, timestamps and before/after values. It never creates GPS or photo evidence. Live Site Office attendance keeps its existing verification.
- Require an authorized effective-dated office schedule before saving attendance. Office reporting uses the same stored minute breakdown as payroll. A checked-in day awaiting checkout must be reviewed before payroll finalization. Protect finalized payroll and preserve the identity and day attribution when transferring employees.

## Employee profiles and workbook reporting

- Both departments share the Info, Attendance and Salary profile. Show Salary only for authorized payroll viewers. Keep employee attendance scoped to the displayed work location and distinguish a missing record from a recorded absence.
- Employee payment details live in the private payroll schema. Active Developers have automatic access at every work location. Admins and Managers need an explicit location payment grant independently of their payroll grants. Developers manage both from Accounts, and payment exports still require payroll export permission and an explicit user selection. Keep full payment values out of roster queries, attendance exports and audit metadata.
- Keep attendance duration calculations in minutes. Use the shared duration formatter for people and Excel elapsed-time number formats for workbook values. Report workbooks use black text, bold headings, numeric totals where appropriate and frozen headings. Import templates keep headings on row 1 and keep identifiers as text.

- Monthly Attendance and Monthly Salary are independent workbooks. Salary exports read saved calculation snapshots and require both Reports and Export access at every covered location. Attendance excludes financial columns. Blank source cells stay blank, and unclassified matrix hours require an explicit regular-hours limit or a reviewed breakdown.

- Head Office attendance reviews use the effective schedule and day-specific employee roster. A monthly office workbook uses one row per employee and date and saves each date through the same guarded office RPC. The single-day template remains supported. In Head Office, both Excel and form submissions require the Manual Attendance grant because they write through the same office RPC. Never synthesize check-in or checkout times from a duration-only workbook.
- The payroll register exposes scoped, paginated salary terms and saved calculation totals. Payment, advance, repayment, allowance and deduction dialogs call the existing audited operations. Partial salary import is explicit and processes independent records through the original validations with stable workbook-and-employee retry keys. Existing historical or finalized payroll cannot be overwritten by an import.

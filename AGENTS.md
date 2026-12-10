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
- Whether attendance may be recorded is decided by `locationVerdict` in `src/lib/geo.ts`, reached through `useLocationGate`; every attendance method disables recording unless `gate.ok`, and `submit_attendance` repeats the checks. There is no exception route. Why: location is mandatory for every method.
- QR attendance is mode `qr` sent through `useSubmitQueue` one worker per job with no photographs; the camera lives in `qr-scanner.tsx` and scan rules in `qr-attendance.tsx`. Why: QR must share the same validation, queue and history as other methods.
- The site map draws with Leaflet and OpenStreetMap tiles; place search goes through the signed-in server function in `src/lib/places.functions.ts` (Geoapify on standalone). Why: the search key must stay on the server.
- Worker QR images and printable cards come from `src/lib/qr-print.ts` and encode only `qr_token`. Why: codes must stay stable and hold no personal details.
- Scan audio lives in `src/lib/scan-sound.ts` and is unlocked by the Start scanning or sound-toggle tap. Why: phones block audio started only by camera callbacks.
- Phone dialogs and sheets share viewport-bounded scrolling and touch-sized close controls; attendance actions stay in document flow. Why: long labels, warnings and safe areas must not obscure controls or lists.
- Site deletion uses `delete_site`; it refuses operational history, cleans unused setup and assignments, and audits the deletion. Why: deleting a site must never erase attendance or orphan manager assignments.

## Repository workflow

- GitHub is the source of truth. Work on `main` in the [development fork](https://github.com/Conspiracy2x/simex-attendance-system). The [upstream repository](https://github.com/boop-lama/simex-attendance-system) remains primary and receives changes through reviewed pull requests.
- Before each development task, check the working tree, fetch both remotes, and compare `origin/main` with `upstream/main`. Update local `main` by fast-forward when possible. If the branches have diverged, inspect both sides and preserve their history. Never force-push, rewrite published history, or push directly upstream.
- Commit and push tested work to the fork only when instructed. Open an upstream pull request only when requested.
- Keep the project compatible with Lovable, Codex and standard local development. Preserve the existing stack, generated integrations, deployment setup, and useful documentation. See [README.md](README.md), [route conventions](src/routes/README.md), and [roadmap.md](roadmap.md).

## Architecture and verification

- The app uses React, TypeScript, TanStack Start and Router for file-based routes, TanStack Query for remote data, Tailwind and Radix UI for presentation, and Vite with the Lovable preset and Nitro for the build. Preserve the preset and generated route tree. Head Office and Factory are future modules. Site Office is the active module.
- Attendance production targets standalone Supabase project `cqbxzaglyayavlyjekny` and Vercel. Supabase supplies native email/password Auth, PostgreSQL, RPCs, and Storage. The existing Lovable Cloud project is demo-only and must be preserved. Review `drizzle/migrations/`, its journal and schema, `supabase/config.toml`, and `src/integrations/supabase/` before proposing backend changes. Preserve the existing backend, Auth settings, bucket, grant boundaries, RLS, and production data.
- Codex maintains additive SQL migrations in `supabase/migrations/`. The clean standalone install uses the versioned Supabase baseline snapshot followed by payroll. Preserve the original Drizzle files and journal as historical provenance. Do not replay them separately or install the fresh baseline over existing data. Coordinate generated types and schema metadata with migrations and reconcile the deployed migration ledger before deployment. Review existing SQL and constraints for overlap. Test changes against an isolated environment and get explicit authorization before applying anything to production. Never reset or replace the production database or delete existing records. Keep credentials, employee data, and production evidence out of Git. Reject unexpected hosted data or migration history and get explicit owner approval before any hosted apply or live switch. See [the fresh standalone runbook](docs/supabase-migration.md).
- For a reproducible install, use `bun install --frozen-lockfile` against `bun.lock`. Run `npm run build`, `npm run lint`, `npm exec -- tsc --noEmit`, and `npm test`. Report baseline failures separately. Use synthetic fixtures and a mocked or isolated backend for browser testing.
- Design for phones first and verify tablet and desktop widths. Use existing SIMEX tokens, touch-sized controls, simple navigation, and bounded scrolling for overlays. Check waiting, error, reconnect, and empty states on unstable connections.

## Site Office business rules

- Staff sign in through native Supabase email/password. Lovable previews use the same staff login. Registration is invite-only, with email verification and Developer approval before account access. Developer and Admin can use all modules. Managers are limited to assigned modules and sites. Keep route guards and database enforcement aligned for all reads, writes and Storage.
- Bangladesh time is the source for calendar days. Display times in 12-hour AM/PM format. The default schedule is 6:30 AM for morning attendance to open, 7:00 AM for first shift start, 12:00 PM for first checkout, 1:30 PM for afternoon attendance to open, 2:00 PM for second shift start, and 5:00 PM for final checkout. Overtime becomes eligible at 5:31 PM under the default policy. Preserve configurable schedules, grace periods, calculation methods, and policy history.
- Automatically select the session from the site schedule and pin it when capture starts. Keep schedule exceptions inside the established workflow and subject to the same location requirements. Preserve the configured calculations for lateness, early departure, worked time and overtime.
- Require a valid, sufficiently accurate and recent location inside the active site's boundary for team, custom-group, individual and QR attendance, including provisional offline captures. Block recording when GPS is unavailable, invalid or outside the boundary. Preserve capture evidence and server-issued confirmation times on sync.
- Use team-first photographic attendance for large crews. A shared group photo belongs to the batch, with a separate attendance record per worker. Compress photos on-device before upload. Any authorized retention workflow must delete only eligible photo objects while preserving attendance records, worked hours, overtime, audit history, and photo metadata. Keep retention configurable and preserve holds.
- Site Managers can add, edit, transfer and activate or deactivate employees within their site access. Only active Developers and Admins may archive, restore or permanently delete employees. Permanent deletion requires the guarded, audited employee lifecycle RPC and refuses any related attendance, payroll, transfer or protected record. Archived employees stay out of live attendance while their historical attendance and payroll remain available.
- Employee imports are scoped to the selected site. Normalize employment type aliases to `permanent`, `contract`, `daily`, or `temporary`. Match team names by case and whitespace normalization. Require explicit confirmation before creating missing teams through the existing site-scoped permissions. Use the stable spelling and existing unique key for concurrent imports. Blank or Unassigned team values save a null team ID. Keep employee workbook edits local until confirmation, preserve existing records, and report partial results. Show matched, unmatched, invalid and ready row counts in employee and salary previews. Keep review decisions keyed by workbook row across filters and pages. Salary imports may create a missing employee only after an explicit profile save under existing site permissions. Use the payroll import RPC for the separate salary confirmation, and provide skipped-row reports without salary amounts.

## Site Office payroll

- Store reviewed imports of historical working hours separately from live attendance. Use one record per employee and day, refuse overlap with live records and corrections, and keep expense comparisons separate from liabilities. Payroll uses reported durations without creating punch timestamps, photos or GPS evidence. Preserve ordinary overtime approval and payroll locking.
- Keep salary access action- and site-specific. Only active Developers have implicit payroll access. Enable salary routes, employee profile tabs, exports and writes only after backend authorization is in place.
- Follow [payroll backend requirements](docs/payroll-backend.md) for database interfaces and staging verification. Keep the reference workbook and employee salary data outside Git. Use blank templates and synthetic fixtures in the repository.
- Keep money in integer poisha and durations in minutes. Use the payroll calculation helpers and existing attendance rules. Preserve effective-dated salary and policy revisions, approved snapshots, and one liability per employee and month across sites.

- Bulk payroll uses the full filtered server roster with a stable UUID cursor and bounded batches. Replaying identical inputs returns the same draft revision.
- Resolve payroll days across sites using verified attendance and effective transfer history. Require the action capability at every contributing site; hold same-day multi-site evidence or unconfirmed policies for review. Keep one employee-month liability and report project expenses independently.
- Preserve approved snapshots and payment history when amending a liability. Recompute allocations from approved weights or post the added expense to an authorized project. Apply report and export permissions independently.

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

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project rules

- Access rules live in `src/lib/access.ts` as pure functions, tested in `src/test/access.test.ts`; guards and screens call them. Why: one tested source for who sees what.
- `src/routes/_authenticated.tsx` is the only gate and runs client-side (`ssr: false`) because the session is browser-held; it puts `access` in route context. Why: no per-page session checks.
- Account, role and invitation changes go through the database functions (`manage_account`, `create_invitation`, `revoke_invitation`), never direct table writes. Why: they enforce Developer-only access and write the audit history.
- Brand name, wordmark and logo come from `src/lib/branding.ts`; colours from tokens in `src/styles.css`. Why: the official logo must be swappable in one place.
- Import what a file uses from `react` explicitly; never rely on a global `React`. Why: a global value reference fails the typecheck (TS2686).
- Attendance calculations (lateness, worked time, overtime, eligibility, day status) are pure functions in `src/lib/attendance-rules.ts`, tested in `src/test/attendance-rules.test.ts`; the `submit_attendance` database function mirrors the eligibility rules. Why: screens, reports and the server must agree.
- Attendance is written only by the `submit_attendance` database function (boundary, photo age, duplicates, server timestamp); no table grants allow direct attendance writes. Why: trusted timestamps and atomic group submissions.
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
- The site map draws with Leaflet and OpenStreetMap tiles; place search goes through the signed-in server function in `src/lib/places.functions.ts` (Google Maps connection). Why: the search key must stay on the server.
- Worker QR images and printable cards come from `src/lib/qr-print.ts` and encode only `qr_token`. Why: codes must stay stable and hold no personal details.
- Scan audio lives in `src/lib/scan-sound.ts` and is unlocked by the Start scanning or sound-toggle tap. Why: phones block audio started only by camera callbacks.
- Phone dialogs and sheets share viewport-bounded scrolling and touch-sized close controls; attendance actions stay in document flow. Why: long labels, warnings and safe areas must not obscure controls or lists.
- Site deletion uses `delete_site`; it refuses operational history, cleans unused setup and assignments, and audits the deletion. Why: deleting a site must never erase attendance or orphan manager assignments.

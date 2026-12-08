# Site controls check

## Rule
“Work on this site” must open the chosen site's dashboard, and that choice must carry through every site page. Deleting an unused site must not erase worker or attendance history.

## Checked places
- Sites page: the button previously only selected the site. It now also opens its dashboard. New-site creation still selects the new site; editing remains on Sites.
- Site Office header selector and shared context: read; selection persists, excludes archived sites, and falls back to an available site after deletion.
- Dashboard, Attendance, Daily attendance, Employees, Teams, Overtime, Corrections, Leave & Holidays, Reports and Settings: read their selected-site inputs and ran every page with a synthetic signed-in Developer. All retain the chosen site through navigation/reloads.
- Shared list queries and day board: read; query keys and requests use the selected site's ID.
- Attendance capture and persisted submission queue: read; captures and uploads keep their original site ID rather than adopting a subsequently selected site. Existing queue tests pass.
- Database `attendance_days`, `submit_attendance`, `can_access_site` and `set_site_managers`: read; reads, attendance writes and assignments use explicit site IDs and existing access checks. Unchanged.
- New `delete_site`: applied and read back; active Developer/Admin required, row locked, all site-linked operational tables and transfer history block deletion, unused schedule setup and manager assignments are removed atomically and deletion is audited. No existing site was deleted.
- Delete confirmation: tested cancel/no request, exact selected ID, refusal preserves the site, pending captures block deletion, and Manager restrictions.

## Verification
- 18 tests passed across deletion, access, routing and submission queue.
- Browser checks at 1257 × 858 and 375 × 780: selected-site dashboard, every site page, cancellation, protected-history refusal, unused-site deletion, reload and fallback; no page errors or horizontal overflow.
- Browser checks used mocked backend responses and synthetic records; no real workers, attendance or sites were created, changed or deleted. Actual destructive deletion against the real backend was intentionally not exercised.
- Latest preview build: OK.
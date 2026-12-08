# SIMEX implementation roadmap

## Done
- “Work on this site” opens the chosen site's dashboard; confirmed deletion is available to Developers/Admins for unused sites only, with history and pending-capture safeguards.
- Attendance usability: explicit method and team selection, clear step progress, one primary next action, compact session/location, editable review and labelled camera controls.
- Foundation: secure entry, invitations, Developer approvals, roles, audit history.
- Site Office: layout and navigation, dashboard, sites with map boundary, employees (with Excel/CSV import, QR identifier, transfers), teams, GPS-verified group attendance with live shared photographs, smart checkout, overtime decisions, corrections, leave and holidays, reports with CSV/Excel/print, per-site attendance rules with history.
- Site assignment for Managers (Developer approval dialog and site form).
- 12-hour AM/PM time everywhere; automatic attendance session with an exception option; clickable dashboard numbers; Daily attendance page with search, date, team and status filters; worker day timeline with photographs and recording manager; background sending of attendance; faster loading and search.

- Mandatory location for every attendance method with continuous checking and no exception route; QR attendance with continuous scanning, printable QR cards (single and bulk); site map with search, my location, draggable and resizable boundaries, undo and redraw; tighter phone layouts.
- Further phone layout improvements: readable navigation labels, bounded scrolling dialogs, larger close controls, camera warnings outside the picture, in-flow attendance actions and wrapping long labels.
- Device-local provisional attendance: offline QR and photo captures are saved before the next capture starts; account-scoped pending jobs and photo blobs survive navigation/reloads and resume online. Expired location/photo evidence is refused, never refreshed or backdated. Sign-out warns about pending captures; old exception decisions remain available.

## Open
- [ ] Verify GPS, camera, audible scan feedback and a real worker's confirmed scan on an on-site phone; verify signed-in address search on an authorized deployed origin. Requires the owner's real device/account, and no made-up workers may be inserted.
- [ ] Photo retention: Developer-only Storage Management page, 90-day cleanup at 03:00 Bangladesh time, preview, history, retention holds. Needs Developer approval before destructive cleanup is switched on.
- [ ] Fully offline reopening/installable app and accepting long-delayed offline attendance. Current device queue supports captures in an already-open, loaded app and reconnects safely; reopening needs internet for access checks and expired evidence requires recapture/correction. No delayed attendance timestamps are accepted or fabricated.
- [ ] Notification centre and reminders (the dashboard "Needs attention" list covers pending decisions only).
- [ ] Bengali interface.
- [ ] Employee photograph, supporting evidence on corrections, company-wide (all sites) report, true PDF file export (print-to-PDF today).
- [ ] Developer panel: system health, compression and retention settings pages.
- [ ] Branded verification and password-reset emails (waits on an email sender domain).
- [ ] Forced sign-out of another person's open sessions on suspension.
- [ ] Checkout after midnight is recorded against the new date (overnight shifts not supported).

Head Office, Factory and the other postponed features stay unbuilt until the owner asks.

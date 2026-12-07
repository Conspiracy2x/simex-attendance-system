# SIMEX implementation roadmap

## Done
- Attendance usability: explicit method and team selection, clear step progress, one primary next action, compact session/location, editable review and labelled camera controls.
- Foundation: secure entry, invitations, Developer approvals, roles, audit history.
- Site Office: layout and navigation, dashboard, sites with map boundary, employees (with Excel/CSV import, QR identifier, transfers), teams, GPS-verified group attendance with live shared photographs, smart checkout, overtime decisions, corrections, leave and holidays, reports with CSV/Excel/print, per-site attendance rules with history.
- Site assignment for Managers (Developer approval dialog and site form).
- 12-hour AM/PM time everywhere; automatic attendance session with an exception option; clickable dashboard numbers; Daily attendance page with search, date, team and status filters; worker day timeline with photographs and recording manager; background sending of attendance; faster loading and search.

- Mandatory location for every attendance method with continuous checking and no exception route; QR attendance with continuous scanning, printable QR cards (single and bulk); site map with search, my location, draggable and resizable boundaries, undo and redraw; tighter phone layouts.

## Open
- [ ] Try the Site Office with the real Developer account on a phone at a site (real GPS and camera); only checked so far with a stubbed backend and a test camera.
- [ ] Photo retention: Developer-only Storage Management page, 90-day cleanup at 03:00 Bangladesh time, preview, history, retention holds. Needs Developer approval before destructive cleanup is switched on.
- [ ] Attendance still being sent is lost if the manager leaves the Site Office or closes the tab before it finishes (a warning shows on closing); keep it across pages and restarts with the offline work.
- [ ] Offline attendance (installable app, queued submissions, synchronisation, logout warning). Must carry location evidence and stay provisional until the server verifies it; today scanning and submitting pause while offline.
- [ ] Notification centre and reminders (the dashboard "Needs attention" list covers pending decisions only).
- [ ] Bengali interface.
- [ ] Employee photograph, supporting evidence on corrections, company-wide (all sites) report, true PDF file export (print-to-PDF today).
- [ ] Developer panel: system health, compression and retention settings pages.
- [ ] Branded verification and password-reset emails (waits on an email sender domain).
- [ ] Forced sign-out of another person's open sessions on suspension.
- [ ] Checkout after midnight is recorded against the new date (overnight shifts not supported).

Head Office, Factory and the other postponed features stay unbuilt until the owner asks.

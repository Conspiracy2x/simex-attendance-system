# SIMEX implementation roadmap

## Done
- Foundation: secure entry, invitations, Developer approvals, roles, audit history.
- Site Office: layout and navigation, dashboard, sites with map boundary, employees (with Excel/CSV import, QR identifier, transfers), teams, GPS-verified group attendance with live shared photographs, smart checkout, overtime decisions, corrections, leave and holidays, reports with CSV/Excel/print, per-site attendance rules with history.
- Site assignment for Managers (Developer approval dialog and site form).

## Open
- [ ] Try the Site Office with the real Developer account on a phone at a site (real GPS and camera); only checked so far with a stubbed backend and a test camera.
- [ ] Photo retention: Developer-only Storage Management page, 90-day cleanup at 03:00 Bangladesh time, preview, history, retention holds. Needs Developer approval before destructive cleanup is switched on.
- [ ] Offline attendance (installable app, queued submissions, synchronisation, logout warning).
- [ ] Notification centre and reminders (the dashboard "Needs attention" list covers pending decisions only).
- [ ] Bengali interface.
- [ ] QR scanning with the camera for individual attendance (identifier exists; workers are found by search today).
- [ ] Employee photograph, supporting evidence on corrections, company-wide (all sites) report, true PDF file export (print-to-PDF today).
- [ ] Developer panel: system health, compression and retention settings pages.
- [ ] Branded verification and password-reset emails (waits on an email sender domain).
- [ ] Forced sign-out of another person's open sessions on suspension.
- [ ] Checkout after midnight is recorded against the new date (overnight shifts not supported).

Head Office, Factory and the other postponed features stay unbuilt until the owner asks.

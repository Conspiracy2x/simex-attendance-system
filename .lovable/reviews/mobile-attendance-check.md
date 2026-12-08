# Phone layout and attendance checks

## Rules
Phone controls must stay readable without covering content. Pending captures must never appear as recorded attendance. Original evidence timestamps, access rules and settled records must remain unchanged.

## Presentation inventory
All content-route heads were inspected, including the sign-in index. The following pages were opened in Playwright with synthetic, network-stubbed account data; no test workers were inserted into the real database.

| Place | Check and outcome |
| --- | --- |
| Sign-in, registration, email verification, forgotten password, reset password | Layout source inspected; 320px rendered checks passed |
| Invalid invitation, access denied, account status, not-found screen | Layout source inspected; 320px rendered checks passed |
| Modules, Head Office placeholder, Factory placeholder | Source inspected; no horizontal overflow at 320, 375, 430, 768 and 1257px; postponed modules unchanged |
| Site Office dashboard and selected-site bar | Source inspected; same five viewport checks passed, long site-name fixture included |
| Attendance selection, worker list, photo capture and confirmation | Source inspected; phone walkthrough reached capture, pending submission, reconnect and confirmed readback; buttons no longer float over lists |
| QR attendance and scanner | Source inspected; narrow layout, continuous scanning, offline pending feedback, failed evidence, fresh rescanning and camera-denied states exercised |
| Employees and teams | Route/list/form source inspected; five viewport page checks passed; editing data was not exercised against production |
| Daily attendance and worker timeline | Route/timeline source inspected; five viewport checks passed; synthetic online scan read back through daily list; missing-photo text no longer constrained to a fixed aspect ratio |
| Overtime, corrections, leave/holidays | Layout/source inspected; five viewport page checks passed; approval semantics unchanged |
| Reports and settings | Layout source inspected; five viewport page checks passed; tables retain their own horizontal scroll and time fields remain AM/PM |
| Sites and boundary editor | Source inspected; page and 320px dialog opened, scrolling and close control checked; Leaflet map retained; Google address search not called |
| Developer approval/account, invitation and activity panels | Panel/dialog source inspected; Developer page viewport checks passed; no real account mutations performed |
| Shared header and sign-out | Source inspected; pending-capture warning dialog opened, stay-signed-in action exercised |
| Shared dialogs, alert dialogs, sheets, selects and buttons | Source inspected; viewport bounds, scroll, long labels and touch close controls improved; More menu and site dialog screenshots inspected |
| QR print/download helper | Browser-safe printable document retained; no worker tokens or settled data changed |

## Attendance flow and background inventory

| Place | Check and outcome |
| --- | --- |
| Mobile hook | Explicit React imports inspected; quoted diagnostic phrase absent; hook regression and automatic type/build checks passed |
| Location gate and boundary rules | Source inspected; every capture still requires location permission, a valid boundary, acceptable accuracy and fresh evidence; no exception request route added |
| Team, custom and individual submission callers | Shared submission path inspected; job and photo evidence saved locally before capture reset; team photo flow exercised |
| QR submission caller | Exercised one worker/no photographs; camera remains running; pending is distinguished from confirmed |
| IndexedDB job/photo store | Eight tests cover reload, account separation, original photo/location evidence, interrupted sends and discard |
| Queue background sender | Four integration tests cover offline restore/reconnect, same client reference, stale rejection, wrong-account prevention and duplicate enqueue; browser QR and photo flows confirmed synthetic readback |
| Reconnect and reload | Real browser-network disconnection tested while an already-loaded app remained open; pending capture restored, original evidence preserved, fresh reconnect confirmed |
| Interrupted confirmation reconciliation | Source inspected: old captures only read an existing batch by their original client reference; no backdating or re-recording of settled batches |
| Attendance invalidation/refresh | Source inspected; targeted attendance refresh retained rather than resetting employee/team caches |
| Scan sound | Sound unlocked in Start scanning/sound-toggle tap; browser AudioContext reached running state; physical audible feedback unverified |
| submit_attendance database function | Live function definition read, not changed: authenticated site access, own idempotent client reference, one worker/no photo for QR, boundary/accuracy/age validation and server timestamp remain enforced |
| review_exception database function and historical UI decisions | Live definition and TodayBatches source read, not changed: Admin-only review, no self-approval, pending-only updates; historical decisions retained |
| Signed-in address search | Sites caller and server function inspected; authenticated Google Places gateway integration retained; no live Google calls made in this sandbox |

## Verification
- 78 tests passed across six test files.
- Latest automatic type/build entry: build OK.
- No page runtime errors in the synthetic walkthroughs.
- No horizontal page overflow in the viewport inventory above; map tiles remain clipped inside their map viewport and wide report tables scroll within their wrapper.
- Camera, menu, pending and confirmed screenshots inspected.
- No production records, permissions or attendance settings changed.

## Limits
- Full offline reopening/installable operation is not implemented. Reopening still requires internet for the existing access checks; saved pending work is restored once signed in.
- Expired evidence is refused and requires recapture or the existing correction process; long-delayed offline attendance is not fabricated.
- Physical GPS/camera/audio and a real worker's database-confirmed scan require an on-site phone and real account.
- Google-dependent address search remains unverified; validate on an authorized deployed origin.

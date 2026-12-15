# Site Office day and night shifts

A shift belongs to an attendance record and its work date. Each employee can work a different shift on another date. Use the start date for overnight work. The live system records the server timestamp. A reviewed workbook with actual times also stores its calculated start and end timestamps. An hours-only row leaves these timestamps empty.

| Shift | Scheduled work | Scheduled break | Default overtime eligibility |
| --- | --- | --- | --- |
| Day | 7:00 AM–5:00 PM | 12:00 PM–2:00 PM | Existing site threshold and method |
| Night | 8:00 PM–5:00 AM the following day | 12:00 AM–1:00 AM | From 5:00 AM |

## Site setup

- Open **Site Office → Attendance settings** to review the Day Shift and Night Shift schedules. Changes are versioned at the selected site. Head Office keeps its independent policy.
- When authorized for Bridge-66, set its Day Shift overtime threshold to **5:00 PM** and select the method that starts at the regular end. Use **Count recorded work during scheduled breaks as eligible overtime** if verified work during lunch should be considered overtime. A lunch gap between punches already excludes that time from worked minutes.
- Night overtime uses the employee’s normal hourly rate at **1.0×**. Saving the new Site Office shift settings also activates **1.0×** for Day Shift from that policy’s effective date, regardless of salary-specific overtime overrides. Prior Day Shift rate policies remain in effect for earlier work dates. Day Shift overtime eligibility still follows the site’s configured threshold and method.
- Night overtime and new shift-tagged historical overtime require the established approval before payment. Historical policy exception approval records the classification rationale and leaves overtime approval as a separate action.

## Recording and importing

- In Live Attendance, select the shift before starting the team, group, individual, or QR capture. The Night Shift date remains the previous calendar date through the permitted early-morning window. GPS and geofencing remain mandatory on live submissions. Use the existing correction workflow to correct recorded times, selecting the following calendar day for overnight punches.
- In Manual Attendance, set the shift in the bulk defaults and override individual entries as needed. Select the work date and record the actual break when known. Authorized manual entries continue to use the GPS-free workflow.
- The Historical Attendance template accepts **Shift Type**, **Work Date**, punch times, **Break (minutes)**, hours, and remarks. A Night Shift remark is a reviewable suggestion. Choose **Calculate from shift times** to use the policy classification or **Use supplied working hours** to retain the workbook’s split. Both modes flag differences. In supplied-hours mode, a payroll reviewer can confirm selected discrepancies together and save one audited reason for all of them. Invalid punches and incomplete overnight shifts still require correction.
- A two-pair record shows the actual break from its punches. A single interval through a scheduled break needs an explicit actual break, including zero when the break was worked. Supplemental break time without exact punch boundaries is deducted from regular, then additional, then overtime minutes. An hours-only record can leave break duration blank.
- Separate Attendance and Salary Excel workbooks include shift labels by work date where saved. The Combined Monthly Register remains in the app. Earlier finalized snapshots display shift information only if present in the saved snapshot.

## Employee classification

Staff Type is the occupation. Designation is the position. Employment Type, Team, work locations and organizational department access retain their existing purposes. The employee workbook recognizes Staff Type, Staff and Stuff. The import preview offers a separate explicit choice to map a legacy Department value into a blank Staff Type. Existing classifications remain as recorded. The private migration archive retains legacy values before transition and again before column retirement.

## Manual rollout

1. Confirm the project is `cqbxzaglyayavlyjekny` and the migration ledger ends at `20261214103000`. Run the package's initial preflight.
2. Apply and verify `20261214115000_site_office_shifts.sql`, then synchronize its history. Apply and verify `20261214115100_employee_staff_type_transition.sql` and synchronize that version too.
3. Deploy the matching frontend and verify employee create, edit, import, protected payment import, export, transfer, and attendance for both shifts. The legacy employee column remains available during this transition.
4. Run the retirement preflight. After confirming the frontend and integrations no longer write the old field, apply `20261214115200_retire_employee_department.sql`. It makes a private second snapshot, verifies the archive, and uses a restricted column drop. Run the postflight and synchronize its history.
5. Review Bridge-66 settings separately. Stop if an expected database result differs and preserve the archive during any rollback.

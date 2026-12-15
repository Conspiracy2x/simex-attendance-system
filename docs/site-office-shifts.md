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

## Production follow-up

- The December 15 read-only inspection found the employee Department column already removed and 70 values in each of the private archive snapshots. The organizational department column on sites and employee Staff Type and Designation remain. Version `20261214115200` was still missing from the ledger. Use the guarded retirement **history synchronization** after rechecking production. Skip the retirement migration itself on this schema.
- Staff Type can be set for existing employees in **Employees → Staff Type → No Staff Type**. Select employees who share one classification and set their Staff Type together. The employee workbook importer skips matching employee IDs and is for new employees. Designation stays independent.
- In **Attendance settings**, choose the effective work date before editing and saving. A dated version applies up to the next version in Rule history. A version saved for today also changes the current site settings. To apply the same rules across a later existing version boundary, review and save the settings at that boundary as well. For Shylet Steel Trestle Bridge, the observed existing baseline is December 14, 2026. If authorized for the whole period, review December 12, December 14 and today separately. Existing finalized payroll is preserved. Drafts that used the old policy should be recalculated.
- Default Day hours are 7:00 AM to 5:00 PM with a 12:00 PM to 2:00 PM break. Default Night hours are 8:00 PM to 5:00 AM with a 12:00 AM to 1:00 AM break. Night overtime begins at shift end. Saving either effective-dated policy through the updated form fixes overtime at the normal hourly rate for both shifts, including salary structures with an override.
- In **Historical attendance import → Assign shifts to saved attendance**, choose the work date. Use the original workbook and displayed punches to select a group, choose a shift, and enter a reason. This updates shift labels on the existing Excel rows, preserves recorded hours and evidence, and writes one audit entry per change. Rows blocked by finalized payroll or live conflicts are unavailable. A batch with incompatible punches is rejected without partial updates. The observed 34 Shylet rows have saved daytime punches and still require explicit review. Recalculate affected drafts before approval.

## Dynamic shifts

- Live attendance uses the effective schedule to suggest a session. If a different shift is still open in an overlapping window, choose the shift explicitly. Live individual, team, custom group and QR entries use that selected session and still require location verification.
- Manual attendance and Excel review evaluate each worker's clock times for their work date. A valid explicit shift takes precedence over a remark. Where the clocks disagree with the label, verify the original times. For duration-only work, select a shift or use an explicit worksheet label or clear Night Shift remark. An authorized supplied-hours exception still needs its existing approval and reason.
- Daily Attendance groups saved records into Day Shift and Night Shift. A Night Shift group needs recorded work or punches for the selected date. Workers without records remain unassigned. A missing worker-day does not create a Site Office absence deduction. Explicit absence and leave evidence still applies.
- At **Historical attendance import → Assign shifts to saved attendance**, choose a work date and select **Include assigned shifts for correction** if a saved manual or Excel entry needs a new shift. An authorized reviewer must enter a reason. The change preserves recorded hours and writes the old and new shift in the audit log. Existing live punch corrections still apply to the underlying live session.
- A known time overlap on neighboring work dates is sent for review. Across midnight, the overnight work remains on the date it starts. An hours-only legacy record has no time interval to compare. If a draft was calculated before this update, recalculate it before approving.

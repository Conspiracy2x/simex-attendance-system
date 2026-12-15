# Site Office day and night shifts

A shift belongs to an attendance record and its work date. Each employee can work a different shift on another date. Use the start date for overnight work. The live system records the server timestamp. A reviewed workbook with actual times also stores its calculated start and end timestamps. An hours-only row leaves these timestamps empty.

| Shift | Scheduled work | Scheduled break | Default overtime eligibility |
| --- | --- | --- | --- |
| Day | 7:00 AM–5:00 PM | 12:00 PM–2:00 PM | Existing site threshold and method |
| Night (confirmed paid-break schedule) | 8:00 PM–4:00 AM the following day | 12:00 AM–1:00 AM, paid | From 4:00 AM |

## Site setup

- Open **Site Office → Attendance settings** to review the Day Shift and Night Shift schedules. Changes are versioned at the selected site. Head Office keeps its independent policy.
- When authorized for Bridge-66, set its Day Shift overtime threshold to **5:00 PM** and select the method that starts at the regular end. Use **Count recorded work during scheduled breaks as eligible overtime** if verified work during lunch should be considered overtime. A lunch gap between punches already excludes that time from worked minutes.
- Night overtime uses the employee’s normal hourly rate at **1.0×**. Saving the new Site Office shift settings also activates **1.0×** for Day Shift from that policy’s effective date, regardless of salary-specific overtime overrides. Prior Day Shift rate policies remain in effect for earlier work dates. Day Shift overtime eligibility still follows the site’s configured threshold and method.
- Night overtime and new shift-tagged historical overtime require the established approval before payment. Historical policy exception approval records the classification rationale and leaves overtime approval as a separate action.

## Recording and importing

- In Live Attendance, select the shift before starting the team, group, individual, or QR capture. The Night Shift date remains the previous calendar date through the permitted early-morning window. GPS and geofencing remain mandatory on live submissions. Use the existing correction workflow to correct recorded times, selecting the following calendar day for overnight punches.
- In Manual Attendance, set the shift in the bulk defaults and override individual entries as needed. Select the work date and record the actual break when known. Authorized manual entries continue to use the GPS-free workflow.
- The Historical Attendance template accepts **Shift Type**, **Work Date**, punch times, **Break (minutes)**, hours, and remarks. A Night Shift remark is a reviewable suggestion. Choose **Calculate from shift times** to use the policy classification or **Use supplied working hours** to retain the workbook’s split. Both modes flag differences. In supplied-hours mode, a payroll reviewer can confirm selected discrepancies together and save one audited reason for all of them. Invalid punches and incomplete overnight shifts still require correction.
- A two-pair record shows the actual break from its punches. An unpaid scheduled break within a single interval needs the actual break duration, including zero when the break was worked. A paid scheduled break can be left blank. Supplemental break time without exact punch boundaries is deducted from regular, then additional, then overtime minutes. An hours-only record can leave break duration blank.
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

## Paid-break rollout

- In **Site Office → Attendance settings**, select the site and the first work date to which this rule applies. Click **Use 8:00 PM–4:00 AM paid-break schedule**, then save. The effective date is the date the shift starts. Review any later saved policy versions separately because each version applies only until the next version.
- Night Shift now pays eight regular hours, including the midnight-to-1:00 AM break, and starts paying eligible overtime at **4:00 AM** at **1.0×**. Standard checkouts at 4:00, 5:00, 6:00, and 7:00 AM yield **0, 1, 2, and 3 overtime hours**, respectively. Use the regular check-in and final checkout for live and QR attendance. Manual and Excel records can leave paid-break punches and duration blank. If a paid break was punched, the portion inside the scheduled break is credited once.
- Day and Night break pay are independent settings. Existing effective versions that don't specify break pay retain their unpaid interpretation. The migration installs calculation support without changing site policies, attendance rows, stored review facts or finalized payroll. For older unfinalized work, enable the policy for the appropriate date before importing and recalculate the affected draft before approval. Inspect previously reviewed import totals before making any separate correction.
- Dynamic detection still uses each work date and site. An inactive Night Shift does not create attendance, wages or absence deductions.

## Employee working arrangements

In **Site Office → Employees**, open an employee profile and choose **Working arrangements**, or select up to 200 employees and use the same bulk action. Choose the effective work date, working-hours method and overtime method independently. A later version supersedes an earlier one at that site. No setting is assigned from Staff Type or Designation.

| Arrangement | Working hours | Overtime |
| --- | --- | --- |
| Standard worker | **Standard Shift Hours**. Use the site's 8:00 PM–4:00 AM paid-break preset for Night Shift. | **Automatic Overtime** calculates from 4:00 AM and uses the employee's normal hourly rate. |
| Fixed Night Shift | **Fixed Working Schedule**. Enable the Night option to start with 8:00 PM–5:00 AM and a paid midnight break. The agreed salary remains in force. | Set **Manually Approved Overtime Only**. The extra scheduled hour through 5:00 AM is regular time. Work outside the schedule needs an explicit reason and decision. |
| Recorded hours | **Recorded Working Hours**. Use the reviewed regular, additional and overtime split. Live punches without such a split are recorded as regular time until a decision allocates overtime. | Set **Manually Approved Overtime Only** for security guards. Review the recorded overtime through **Site Office → Overtime**. |

Manual and Excel entry check the actual shift and payable totals. Under **Use supplied working hours**, confirmed splits can use fewer payable minutes than the punch span, while exceeding that span needs review. The authorized historical-exception flow is still available. A shift choice belongs to one attendance record and work date. Employees with no arrangement keep the existing site and payroll rules.

Use the **Overtime** screen to enter approved minutes and a reason for a manual overtime decision. The system verifies the minutes against saved attendance, records the actor and reason, and blocks changes that would affect finalized payroll. The existing live GPS and photo verification still applies. Live and QR keep the site's shared capture session controls and check each worker's effective time window at submission.

This migration creates policy storage and approval validation only. It assigns no employee policies and changes no salary structures, saved attendance hours or finalized payroll. Review affected drafts after setting policies.

## Extended Day Shift imports

Day Shift stays on its original work date when the final checkout falls after midnight. Use **Use supplied working hours** and check the rows. An approved reviewer must confirm the policy exception with an audit reason before importing an overnight Day Shift or a day exceeding the site's usual hours limit. Payroll overtime approval remains a separate decision. Payable hours cannot exceed the recorded work, and a record can span at most 24 hours.

When an unpaid-break row has complete punches and decisive supplied totals, the import suggests the difference between the punch span and payable hours. Confirm the suggested durations in bulk or edit an individual row. Zero is a valid confirmation. Paid Night Shift breaks are excluded from this suggestion. After confirmation, validation reruns against the database and keeps any genuine remaining issues visible.

For the December 12 example, enter **7:00 AM–12:00 PM** and **2:00 PM–12:00 AM**, with **8 regular**, **0 additional** and **7 overtime** hours. The record remains **Day Shift, December 12**, with checkout at **12:00 AM on December 13**.

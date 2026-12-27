# Salary eligibility from 26 December 2026

The cutover uses the attendance work date in Asia/Dhaka. Hourly payroll divides monthly basic by the employee’s standard monthly working hours and uses the resulting rate for regular time, additional time and explicitly approved overtime. Staff with fixed pay earn the monthly basic for full-month coverage. Each fixed portion uses the number of applicable calendar days divided by the number of calendar days in that month. Authorized leave leaves that portion intact. The calculator rounds cumulative poisha amounts per salary revision and calculation method. Eligibility changes do not create a second monthly liability.

For BDT 26,000 and 208 standard monthly hours, eight hours earns BDT 1,000. Three approved overtime hours add BDT 375. At BDT 31,000 monthly basic in December, six fixed days earn BDT 6,000 before allowances or reviewed deductions.

## Manual rollout for SIMEX Attendance System

Use the standalone project with reference `cqbxzaglyayavlyjekny`. Match the project reference in the Supabase dashboard before opening the SQL Editor. If the database is already partly upgraded, stop and reconcile the actual objects and migration ledger before continuing.

1. Confirm backup or point-in-time recovery availability in Supabase and choose a quiet payroll window. Keep the current app revision and record the preflight counts.
2. Run [01-preflight.sql](sql/salary-eligibility/01-preflight.sql). Expect no missing prerequisites or target version, all object and function-definition checks true and no site rows in the legacy-policy check. Investigate discrepancies before continuing.
3. Run the full [20261226120000_salary_eligibility.sql](../supabase/migrations/20261226120000_salary_eligibility.sql) in the SQL Editor. This is the corrected file with the original version. It runs in one transaction and retains the installed live Night Shift evidence query. If an assertion fails, inspect the reported schema difference before retrying.
4. Run [03-postflight.sql](sql/salary-eligibility/03-postflight.sql) and check the expected results in the file. Save the review queue privately. Existing Site Office policies explicitly saved for 26 December and pre-existing custom Night Shift schedules are retained. Review any site where the 4:00 AM check is false before payroll resumes. Existing schedule overrides are retained. The synthetic check must show 480 regular minutes at 4:00 AM, zero overtime at 4:00 AM and one overtime minute at 4:01 AM.
5. Run [04-record-history.sql](sql/salary-eligibility/04-record-history.sql) only after verifying the new database objects. This records the applied migration without replaying its SQL.
6. Release the matching code from the development fork through the existing GitHub and Vercel workflow. Keep payroll generation and finalization paused between the database and application releases. From 26 December onward the updated database accepts only the matching salary calculation version.
7. For each site and Head Office, open **Salary & Payroll → Employees → Overtime eligibility → Needs configuration**. Review the assignment and salary structures. Set each employee to **Yes** for hourly pay or **No** for fixed salary. Set standard monthly hours and monthly basic before choosing hourly pay. Review all matched employees before confirming a bulk change. The migration makes no assignments.
8. In **Monthly Salary**, recalculate draft payroll. Review unauthorized absences and projected deductions. Verify that approved snapshots and payment totals still match the preflight baseline. Finalize through the existing payroll approval workflow after management review.

Use synthetic records for acceptance. Check hourly day work and approved lunch work, a Night Shift ending after midnight, fixed and mixed salary periods, unauthorized absence review, salary import with a blank eligibility cell, and users with only attendance permissions. Compare monthly salary breakdowns with both existing separate Excel exports. Exercise live Site Office attendance without valid GPS and the existing authorized Manual Attendance and Head Office paths.

The SQL is additive. If verification fails before commit, the migration transaction rolls back. After commit, pause payroll writes and preserve the audit records. Resolve issues through a reviewed corrective migration or recover to a verified restore point. Deploying the old frontend alone would leave post-cutover payroll blocked.

## Scope and acceptance limits

Unauthorized absence decisions are based on explicit reviewed absent records, with approved leave excluded. They apply a custom amount per selected date. Payroll blocks if the combined amount exceeds the prorated fixed earnings. Missing attendance stays distinct from a confirmed absence.

Calendar-day fixed salary proration is the supported method. Existing attendance data entry and export layouts are retained. The new eligibility choice controls salary computation, while Employee Working Arrangements continue to control their existing attendance and historical import validation. Staff using special punch or entered-hours rules still need the relevant effective-dated working arrangement. Confirm the Attendance and Salary workbooks against your approved templates before rollout.

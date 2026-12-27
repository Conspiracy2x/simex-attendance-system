-- Expected: 2 rows with rls_enabled=true and direct_read=false.
select c.relname, c.relrowsecurity as rls_enabled,
  has_table_privilege('authenticated',c.oid,'SELECT') or has_table_privilege('anon',c.oid,'SELECT') as direct_read
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='payroll_private' and c.relname in ('salary_eligibility','fixed_absence_decisions')
order by c.relname;

-- Expected: authenticated_rpc=true, anonymous_rpc=false and the remaining checks=true.
select
  has_function_privilege('authenticated','public.salary_eligibility_request(uuid,text,jsonb)','EXECUTE') as authenticated_rpc,
  has_function_privilege('anon','public.salary_eligibility_request(uuid,text,jsonb)','EXECUTE') as anonymous_rpc,
  strpos(pg_get_functiondef('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)'::regprocedure), 'fixedAbsenceConfirmed')>0 as payroll_inputs_updated,
  (select body ~ $pattern$jsonb_build_object[(][[:space:]]*'shiftType'[[:space:]]*,[[:space:]]*b[.]shift_type[)]$pattern$
      and strpos(body,'payroll_private.employee_work_policy(')>0
      and strpos(body,'payroll_private.history_live_conflict(')>0
    from (select pg_get_functiondef('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)'::regprocedure) as body) f
  ) as live_night_and_existing_attendance_preserved,
  strpos(pg_get_functiondef('payroll_private.store_calculation(uuid,uuid,uuid,date,text,jsonb,boolean,integer)'::regprocedure), 'Configure overtime eligibility')>0 as approval_guard_present,
  strpos(pg_get_functiondef('public.payroll_import_reviewed_rows(uuid,jsonb)'::regprocedure), 'overtimeEligible')>0 as import_hook_present;

-- Expected: both zero immediately after applying and before users configure policies.
select
  (select count(*) from payroll_private.salary_eligibility) as eligibility_decisions,
  (select count(*) from payroll_private.fixed_absence_decisions) as absence_decisions;

-- Default for existing sites without an explicit cutover policy:
-- 07:00 to 17:00, unpaid 12:00 to 14:00, overtime from 17:00.
-- Night defaults to 20:00 to 04:00 with a paid break; existing explicit night settings are retained.
select s.code, v.effective_from, v.policy->>'morningStart' as day_start,
  v.policy->>'morningEnd' as lunch_start, v.policy->>'afternoonStart' as lunch_end,
  v.policy->>'regularEnd' as day_end, v.policy->>'overtimeThreshold' as day_overtime_from,
  v.policy->'nightShift' as night_shift, v.policy->'nightBreakPaid' as night_break_paid,
  (payroll_private.night_shift_schedule(v.policy))[4] = 1680 as night_overtime_starts_at_4am
from public.sites s
left join lateral (
  select p.effective_from,p.policy from public.site_policy_versions p
  where p.site_id=s.id and p.effective_from<=date '2026-12-26'
  order by p.effective_from desc,p.created_at desc,p.id limit 1
) v on true
where s.department='site_office'
order by s.code;

-- Expected: all true. Synthetic calculation only. No production records are written.
with defaults as (select payroll_private.site_salary_shift_defaults('{}'::jsonb) as policy)
select
  (payroll_private.night_shift_schedule(policy))[4]=1680 as default_night_overtime_4am,
  (payroll_private.site_shift_work_minutes('{"mi":1200,"fo":240}'::jsonb,policy,'night',null))[1]=480 as paid_break_counts_at_4am,
  (payroll_private.site_shift_work_minutes('{"mi":1200,"fo":240}'::jsonb,policy,'night',null))[3]=0 as no_overtime_at_4am,
  (payroll_private.site_shift_work_minutes('{"mi":1200,"fo":241}'::jsonb,policy,'night',null))[3]=1 as overtime_accrues_after_4am
from defaults;

-- Expected: same counts as preflight in a quiet window.
select
  (select count(*) from public.employees) as employees,
  (select count(*) from public.attendance_records) as live_attendance,
  (select count(*) from payroll_private.historical_attendance) as reviewed_attendance,
  (select count(*) from payroll_private.structures) as salary_structures,
  (select count(*) from payroll_private.liabilities where status<>'draft') as historical_and_finalized_payroll,
  (select count(*) from payroll_private.snapshots) as approved_snapshots,
  (select count(*) from payroll_private.payments) as payments;

-- Review queue. Keep the result inside SIMEX.
select s.code as location,e.employee_code
from public.employees e join public.sites s on s.id=e.site_id
where e.status='active' and s.department in ('site_office','head_office')
  and payroll_private.salary_eligibility_at(e.id,(now() at time zone 'Asia/Dhaka')::date) is null
order by s.code,e.employee_code;

-- Run in the Supabase SQL Editor for project cqbxzaglyayavlyjekny.
-- Expected: missing_versions is an empty array and target_recorded is false.
with required(version) as (
  values
    ('20261208101327'),
    ('20261209103245'),
    ('20261210121000'),
    ('20261210153000'),
    ('20261210170000'),
    ('20261210182000'),
    ('20261210190000'),
    ('20261212093000'),
    ('20261212100000'),
    ('20261212170000'),
    ('20261213113000'),
    ('20261213130000'),
    ('20261213163000'),
    ('20261213173000'),
    ('20261213181500'),
    ('20261214103000'),
    ('20261214115000'),
    ('20261214115100'),
    ('20261214115200'),
    ('20261215100000'),
    ('20261215110000'),
    ('20261215120000'),
    ('20261215130000'),
    ('20261215140000'),
    ('20261219110000'),
    ('20261219140000')
)
select array(
  select r.version from required r
  where not exists (select from supabase_migrations.schema_migrations m where m.version=r.version)
  order by r.version
) as missing_versions,
exists(select from supabase_migrations.schema_migrations where version='20261226120000') as target_recorded;

-- Expected: all new objects absent and all prerequisite RPCs present.
select to_regclass('payroll_private.salary_eligibility') is null as eligibility_absent,
  to_regclass('payroll_private.fixed_absence_decisions') is null as absence_decisions_absent,
  to_regprocedure('public.salary_eligibility_request(uuid,text,jsonb)') is null as eligibility_rpc_absent,
  to_regprocedure('public.payroll_import_reviewed_rows(uuid,jsonb)') is not null as import_rpc_present,
  to_regprocedure('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)') is not null as inputs_present,
  to_regprocedure('payroll_private.store_calculation(uuid,uuid,uuid,date,text,jsonb,boolean,integer)') is not null as store_present;

-- Expected: every definition check is true. These are read-only checks of the
-- installed function bodies. Stop if any value is false or null.
with installed as (
  select
    pg_get_functiondef(to_regprocedure('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)')) as inputs,
    pg_get_functiondef(to_regprocedure('payroll_private.store_calculation(uuid,uuid,uuid,date,text,jsonb,boolean,integer)')) as storage,
    pg_get_functiondef(to_regprocedure('public.payroll_import_reviewed_rows(uuid,jsonb)')) as reviewed_import
)
select
  inputs ~ $pattern$'attendancePolicy'[[:space:]]*,[[:space:]]*coalesce[(]sp[.]policy[[:space:]]*,[[:space:]]*s[.]policy[)]$pattern$
    and strpos(inputs,'payroll_private.employee_work_policy(')>0
    and inputs ~ $pattern$jsonb_build_object[(][[:space:]]*'shiftType'[[:space:]]*,[[:space:]]*b[.]shift_type[)]$pattern$
    and strpos(inputs,'payroll_private.history_live_conflict(')>0
    and strpos(inputs,'''salaryEligibility''')=0
    and (select count(*) from regexp_matches(inputs,
      $pattern$[|][|][[:space:]]*case[[:space:]]+when[[:space:]]+hi[.]id[[:space:]]+is[[:space:]]+null[[:space:]]+then[[:space:]]+'[{][}]'::jsonb$pattern$,'gi'))=1 as daily_evidence_ready,
  (select count(*) from regexp_matches(storage,
    $pattern$perform payroll_private[.]lock_month[(]worker,period[)];$pattern$,'g'))=1
    and strpos(storage,'fingerprint is distinct from md5(source::text)')>0
    and strpos(storage,'existing.revision is distinct from expected_revision')>0
    and strpos(storage,'hashtextextended(worker::text,12904)')=0 as storage_lock_ready,
  (select count(*) from regexp_matches(storage,'if approve then','g'))=1 as approval_boundary_ready,
  (select count(*) from regexp_matches(reviewed_import,
    $pattern$result := result [|][|] jsonb_build_array[(]jsonb_build_object[(]'index',row_num-1,'status','saved'[)][)];$pattern$,'g'))=1
    and strpos(reviewed_import,'perform payroll_private.route(')>0
    and strpos(reviewed_import,'''already_saved''')>0
    and strpos(reviewed_import,'''overtimeEligible''')=0 as reviewed_import_ready
from installed;

-- Expected: zero rows. Review any site that has old attendance but no earlier policy snapshot.
select s.id,s.code
from public.sites s
where s.department='site_office'
  and not exists(select from public.site_policy_versions v where v.site_id=s.id and v.effective_from < date '2026-12-26')
  and (exists(select from public.attendance_records a where a.site_id=s.id and a.work_date < date '2026-12-26')
    or exists(select from payroll_private.historical_attendance a where a.site_id=s.id and a.work_date < date '2026-12-26'));

-- Save these counts and compare immediately after applying in a quiet payroll window.
select
  (select count(*) from public.employees) as employees,
  (select count(*) from public.attendance_records) as live_attendance,
  (select count(*) from payroll_private.historical_attendance) as reviewed_attendance,
  (select count(*) from payroll_private.structures) as salary_structures,
  (select count(*) from payroll_private.liabilities where status<>'draft') as historical_and_finalized_payroll,
  (select count(*) from payroll_private.snapshots) as approved_snapshots,
  (select count(*) from payroll_private.payments) as payments;

-- Run only after postflight and acceptance checks pass. This only writes the existing Supabase migration ledger.
begin;
do $record$
begin
  if to_regclass('supabase_migrations.schema_migrations') is null
    or not exists(select from supabase_migrations.schema_migrations where version='20261219140000') then
    raise exception 'Expected prerequisite is absent from the migration ledger.';
  end if;
  if to_regclass('payroll_private.salary_eligibility') is null
    or to_regclass('payroll_private.fixed_absence_decisions') is null
    or to_regprocedure('public.salary_eligibility_request(uuid,text,jsonb)') is null
    or strpos(pg_get_functiondef('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)'::regprocedure),'fixedAbsenceConfirmed')=0
    or strpos(pg_get_functiondef('payroll_private.store_calculation(uuid,uuid,uuid,date,text,jsonb,boolean,integer)'::regprocedure),'Configure overtime eligibility')=0
    or strpos(pg_get_functiondef('public.payroll_import_reviewed_rows(uuid,jsonb)'::regprocedure),'overtimeEligible')=0 then
    raise exception 'Verify the complete salary eligibility migration before recording it.';
  end if;
  if exists(select from supabase_migrations.schema_migrations
    where version='20261226120000' and name is distinct from 'salary_eligibility') then
    raise exception 'The ledger has a conflicting entry for version 20261226120000.';
  end if;
  insert into supabase_migrations.schema_migrations(version,name)
  values ('20261226120000','salary_eligibility')
  on conflict(version) do nothing;
end $record$;
commit;

-- Expected: exactly one row named salary_eligibility.
select version,name from supabase_migrations.schema_migrations where version='20261226120000';

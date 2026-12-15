-- Run after deploying and verifying the Staff Type application.
begin;

lock table public.employees in access exclusive mode;

do $archive_guard$
begin
  if to_regclass('payroll_private.legacy_employee_departments') is null
    or not exists(select from pg_class where oid='payroll_private.legacy_employee_departments'::regclass and relrowsecurity)
    or has_table_privilege('authenticated','payroll_private.legacy_employee_departments','SELECT')
    or strpos(pg_get_functiondef('public.import_employees_with_payment(uuid,jsonb)'::regprocedure),'source.department')>0 then
    raise exception 'Verify the Staff Type transition before retiring employee Department.';
  end if;
end $archive_guard$;

insert into payroll_private.legacy_employee_departments(employee_id,phase,legacy_department)
select id,'before_retirement',department from public.employees where department<>'';

do $verify$
begin
  if exists(select from public.employees e
    where e.department<>'' and not exists(select from payroll_private.legacy_employee_departments a
      where a.phase='before_retirement' and a.employee_id=e.id and a.legacy_department=e.department)) then
    raise exception 'Legacy Department archive verification failed.';
  end if;
end $verify$;

alter table public.employees drop column department restrict;

commit;

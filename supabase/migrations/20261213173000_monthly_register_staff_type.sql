begin;

-- Independent of department, designation, payroll category and employment type.
alter table public.employees add column staff_type text
  check (length(staff_type)<=80);

-- A view-only projection of persisted payroll. The workbook RPC retains its own export grants.
create function public.payroll_monthly_register_days(p_site uuid,p_month date,p_workers uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
begin
  perform payroll_private.require_access(v_actor,p_site,'view');
  if p_month is null or extract(day from p_month)<>1
    or coalesce(cardinality(p_workers),0) not between 1 and 100 then
    raise exception 'Choose a month and a page of up to 100 employees.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'employeeId',r.id,'staffType',e.staff_type,'status',l.status,
      'calculation',case when l.id is null then null else jsonb_build_object(
        'dailyEarnings',case when l.status='historical' then l.calculation->'dailyEarnings' end,
        'days',case when l.status<>'historical' then (
          select jsonb_agg(jsonb_build_object(
            'date',d->'date','regularEarnings',d->'regularEarnings','overtimeEarnings',d->'overtimeEarnings',
            'actualMinutes',d->'actualMinutes','status',d->'status','attendanceSource',d->'attendanceSource'))
          from jsonb_array_elements(case when jsonb_typeof(l.calculation->'days')='array'
            then l.calculation->'days' else '[]' end) d
        ) end
      ) end
    ) order by r.id)
    from payroll_private.roster(v_actor,p_site,p_month,null,null,'') r
    join public.employees e on e.id=r.id
    left join payroll_private.liabilities l on l.id=r.liability_id
      and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'view')
    where r.id=any(p_workers)
  ),'[]');
end $$;
revoke all on function public.payroll_monthly_register_days(uuid,date,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.payroll_monthly_register_days(uuid,date,uuid[]) to authenticated;

create or replace function public.reviewed_attendance_days(p_site uuid,p_from date,p_to date,p_worker uuid default null,
  p_after_date date default null,p_after_worker uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or p_site is null or not public.can_access_site(p_site) then
    raise exception 'Site attendance access required.' using errcode='42501'; end if;
  if p_from is null or p_to is null or p_to-p_from not between 0 and 92 then
    raise exception 'Select up to 93 days.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.date,x."employeeId") from (
    select h.employee_id as "employeeId",h.work_date as date,h.source,h.punches,h.remarks,h.office_work as office,
      h.regular_minutes as "regularMinutes",h.additional_minutes as "additionalMinutes",
      h.overtime_minutes as "overtimeMinutes",h.attendance_status as status,
      jsonb_build_object('name',e.full_name,'code',e.employee_code,'staffType',e.staff_type,'designation',e.designation) as "attendanceEmployee"
    from payroll_private.historical_attendance h
    join public.employees e on e.id=h.employee_id
    where h.site_id=p_site and h.work_date between p_from and p_to and (p_worker is null or h.employee_id=p_worker)
      and (p_after_date is null or (h.work_date,h.employee_id)>(p_after_date,p_after_worker))
      and not payroll_private.history_live_conflict(h.employee_id,h.work_date)
    order by h.work_date,h.employee_id limit 1000
  ) x),'[]');
end $$;

create or replace function public.head_office_report(p_site uuid,p_from date,p_to date,p_after date default null,p_worker uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not public.can_access_site(p_site) or not exists(select from public.sites where id=p_site and department='head_office') then
    raise exception 'Head Office access required.' using errcode='42501';
  end if;
  if p_from is null or p_to is null or p_to-p_from not between 0 and 30 then
    raise exception 'Choose a report range of up to 31 days.';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(r) order by r.date,r.id) from (
    select e.id,e.employee_code as code,e.full_name as name,e.staff_type as "staffType",e.designation,h.work_date as date,
      h.attendance_status as status,h.remarks,h.source,h.office_work as office,
      h.regular_minutes as regular,h.additional_minutes as additional,h.overtime_minutes as overtime
    from payroll_private.historical_attendance h join public.employees e on e.id=h.employee_id
    where h.site_id=p_site and h.work_date between p_from and p_to
      and (p_after is null or (h.work_date,h.employee_id)>(p_after,p_worker))
      and not payroll_private.history_live_conflict(h.employee_id,h.work_date)
    order by h.work_date,h.employee_id limit 1000
  ) r),'[]');
end $$;

create or replace function public.import_employees_with_payment(p_site uuid,p_rows jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); entry jsonb; payment jsonb; new_id uuid;
  source public.employees%rowtype; saved jsonb:='[]';
begin
  if not coalesce(payroll_private.can_manage_employee_payment(actor,p_site),false) then
    raise exception 'Employee payment access required.' using errcode='42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 200 then
    raise exception 'Import between 1 and 200 employees per batch.';
  end if;
  for entry in select value from jsonb_array_elements(p_rows) loop
    payment:=payroll_private.validate_employee_payment(coalesce(entry->'payment','{}'));
    source:=jsonb_populate_record(null::public.employees,entry-'payment');
    if source.team_id is not null and not exists(select from public.teams where id=source.team_id and site_id=p_site) then
      raise exception 'Choose a team at this work location.';
    end if;
    insert into public.employees(employee_code,full_name,designation,department,employment_type,mobile_number,
      joining_date,team_id,site_id,profile_details,staff_type)
    values(source.employee_code,source.full_name,source.designation,source.department,source.employment_type,
      source.mobile_number,source.joining_date,source.team_id,p_site,coalesce(source.profile_details,'{}'),nullif(btrim(source.staff_type),''))
    on conflict(employee_code) do nothing returning id into new_id;
    if found then
      saved:=saved||jsonb_build_array(jsonb_build_object('employee_code',source.employee_code));
      if payment <> '{}' then
        insert into payroll_private.employee_payment_details(employee_id,details) values(new_id,payment);
        insert into public.audit_logs(actor_id,action,subject_id,details)
          values(actor,'employee_payment_updated',new_id,jsonb_build_object('siteId',p_site));
      end if;
    end if;
  end loop;
  return saved;
end $$;

commit;

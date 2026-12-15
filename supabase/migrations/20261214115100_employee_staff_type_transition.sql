begin;

-- Keep original occupational department values in a private archive. Existing
-- Staff Type and Designation are independent and are never derived from it.
create table payroll_private.legacy_employee_departments (
  employee_id uuid not null,
  phase text not null check (phase in ('before_transition','before_retirement')),
  legacy_department text not null,
  archived_at timestamptz not null default now(),
  primary key (employee_id,phase)
);
alter table payroll_private.legacy_employee_departments enable row level security;
revoke all on payroll_private.legacy_employee_departments from public,anon,authenticated,service_role;

lock table public.employees in share row exclusive mode;
insert into payroll_private.legacy_employee_departments(employee_id,phase,legacy_department)
select id,'before_transition',department from public.employees where department<>'';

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
    insert into public.employees(employee_code,full_name,designation,employment_type,mobile_number,
      joining_date,team_id,site_id,profile_details,staff_type)
    values(source.employee_code,source.full_name,source.designation,source.employment_type,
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

create or replace function payroll_private.roster(actor uuid, site uuid, period date, team uuid, category_filter text, needle text)
returns table(id uuid,full_name text,employee_code text,designation text,team_id uuid,liability_id uuid,status text,revision integer,net text,paid text,category text)
language sql stable set search_path='' as $$
  with candidates as (
    select e.id from public.employees e where e.site_id=site and e.status='active'
    union
    select t.employee_id from public.employee_transfers t where t.from_site_id=site
      and t.from_site_id is distinct from t.to_site_id
      and (t.moved_at at time zone 'Asia/Dhaka')::date>=period
      and (t.moved_at at time zone 'Asia/Dhaka')::date<(period+interval '1 month')::date
    union
    select t.employee_id from public.employee_transfers t where t.from_site_id=site
      and (t.moved_at at time zone 'Asia/Dhaka')::date>=(period+interval '1 month')::date
      and not exists (select 1 from public.employee_transfers prior where prior.employee_id=t.employee_id
        and prior.from_site_id is distinct from prior.to_site_id and prior.moved_at<t.moved_at
        and (prior.moved_at at time zone 'Asia/Dhaka')::date>=period)
    union
    select r.employee_id from public.attendance_records r where r.site_id=site and r.work_date>=period
      and r.work_date<(period+interval '1 month')::date and r.status in ('confirmed','pending')
    union
    select c.employee_id from public.attendance_corrections c where c.site_id=site and c.work_date>=period
      and c.work_date<(period+interval '1 month')::date and c.status='approved'
    union
    select h.employee_id from payroll_private.historical_attendance h where h.site_id=site and h.work_date>=period
      and h.work_date<(period+interval '1 month')::date
    union
    select l.employee_id from payroll_private.liabilities l where l.month=period and (l.site_id=site or site=any(l.scope_sites))
      and payroll_private.can_scope(actor,l.site_id,l.scope_sites,'view')
  )
  select e.id,e.full_name,e.employee_code,e.designation,e.team_id,l.id,l.status,l.revision,
    l.net::text,l.paid::text,salary.category
  from candidates c join public.employees e on e.id=c.id
  left join payroll_private.liabilities l on l.employee_id=e.id and l.month=period and
    (l.site_id=site or site=any(l.scope_sites)) and payroll_private.can_scope(actor,l.site_id,l.scope_sites,'view')
  left join lateral (
    select s.category from payroll_private.structures s where s.site_id=site and s.employee_id=e.id
      and s.effective_from<(period+interval '1 month')::date order by s.effective_from desc limit 1
  ) salary on true
  where (e.joining_date is null or e.joining_date<(period+interval '1 month')::date or l.id is not null)
    and (team is null or e.team_id=team) and (category_filter is null or salary.category=category_filter)
    and (needle='' or strpos(lower(e.full_name),lower(needle))>0 or strpos(lower(e.employee_code),lower(needle))>0
      or strpos(lower(e.designation),lower(needle))>0 or strpos(lower(coalesce(e.staff_type,'')),lower(needle))>0)
$$;

create or replace function public.payroll_review_register(
  p_site uuid, p_month date, p_offset integer default 0,
  p_search text default '', p_team uuid default null, p_category text default null,
  p_summary boolean default false
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
begin
  perform payroll_private.require_access(v_actor,p_site,'view');
  if p_month is null or extract(day from p_month)<>1 then
    raise exception 'Select a payroll month.';
  end if;
  if p_summary then
    return (
      select jsonb_build_object(
        'gross',sum((l.calculation->>'gross')::numeric)::text,
        'deductions',sum((l.calculation->>'deductions')::numeric)::text,
        'net',sum(l.net)::text)
      from payroll_private.liabilities l
      where l.month=p_month and (l.site_id=p_site or p_site=any(l.scope_sites))
        and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'view')
    );
  end if;
  return jsonb_build_object('workers',coalesce((
    select jsonb_agg(to_jsonb(r) || jsonb_build_object('structure',s.value,'figures',f.value,'staff_type',employee.staff_type)
      order by r.full_name,r.id)
    from (
      select * from payroll_private.roster(v_actor,p_site,p_month,p_team,nullif(p_category,''),left(coalesce(p_search,''),100))
      order by full_name,id limit 100 offset greatest(0,least(coalesce(p_offset,0),100000))
    ) r
    join public.employees employee on employee.id=r.id
    left join lateral (
      select jsonb_build_object(
        'id',s.id,'category',s.category,'method',s.method,'custom_basis',s.custom_basis,
        'effective_from',s.effective_from,'monthly_basic',s.monthly_basic::text,
        'monthly_minutes',s.monthly_minutes,'salary_days',s.salary_days,
        'standard_daily_minutes',s.daily_minutes,'hourly_rate',s.hourly_rate::text,
        'daily_rate',s.daily_rate::text,'overtime_rate',s.overtime_rate::text,'allowances',s.allowances
      ) value
      from payroll_private.structures s where s.employee_id=r.id and s.site_id=p_site
        and s.effective_from<(p_month+interval '1 month')::date
      order by s.effective_from desc limit 1
    ) s on true
    left join lateral (
      select jsonb_build_object(
        'issues',jsonb_array_length(case when jsonb_typeof(c->'issues')='array' then c->'issues' else '[]' end),
        'monthlyBasic',c->>'monthlyBasic','basic',c->>'basic','regular',coalesce(c->>'regular',c->>'basic'),'overtime',c->>'overtime',
        'allowances',c->>'allowances','deductions',c->>'deductions','gross',c->>'gross',
        'advance',coalesce(c->>'advance',case when l.status in ('approved','partially_paid','paid') then (
          select coalesce(sum(rp.amount),0)::text from payroll_private.repayments rp
          where rp.liability_id=l.id) end),
        'food',coalesce(c->>'food',days.food),'mobile',coalesce(c->>'mobile',days.mobile),
        'other',coalesce(c->>'other',days.other),'recorded',days.recorded,'present',days.present,
        'absent',days.absent,'leave',days.leave,'regularMinutes',days.regular,
        'additionalMinutes',days.additional,'overtimeMinutes',days.overtime,
        'payableOvertimeMinutes',days.payable
      ) value from payroll_private.liabilities l
      cross join lateral (select l.calculation c) payload
      left join lateral (
        select count(*) filter(where d->>'status' in ('present','complete','half_day','absent','leave') or d->>'attendanceSource' is not null) recorded,
          count(*) filter(where d->>'status' in ('present','complete','half_day')) present,
          count(*) filter(where d->>'status'='absent') absent,
          count(*) filter(where d->>'status'='leave' or coalesce((d->>'approvedLeaveUnits')::integer,0)>0) leave,
          sum((d->>'regularMinutes')::integer) regular, sum((d->>'additionalMinutes')::integer) additional,
          sum((d->>'eligibleOvertimeMinutes')::integer) overtime, sum((d->>'payableOvertimeMinutes')::integer) payable,
          (select sum((a->>'amount')::numeric)::text from jsonb_array_elements(c->'days') day
            cross join lateral jsonb_array_elements(day->'allowances') a where lower(a->>'id')='food') food,
          (select sum((a->>'amount')::numeric)::text from jsonb_array_elements(c->'days') day
            cross join lateral jsonb_array_elements(day->'allowances') a where lower(a->>'id')='mobile') mobile,
          (select sum((a->>'amount')::numeric)::text from jsonb_array_elements(c->'days') day
            cross join lateral jsonb_array_elements(day->'allowances') a where lower(a->>'id') not in ('food','mobile')) other
        from jsonb_array_elements(case when jsonb_typeof(c->'days')='array' then c->'days' else '[]' end) d
        having count(*)>0
      ) days on true
      where l.id=r.liability_id and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'view')
    ) f on true
  ),'[]'));
end $$;

commit;

begin;

create table payroll_private.salary_eligibility (
  employee_id uuid not null references public.employees(id) on delete restrict,
  effective_from date not null check (effective_from >= date '2026-12-26'),
  eligible boolean not null,
  site_id uuid not null references public.sites(id),
  changed_by uuid not null,
  changed_at timestamptz not null default now(),
  primary key (employee_id, effective_from)
);

create table payroll_private.fixed_absence_decisions (
  employee_id uuid not null references public.employees(id) on delete restrict,
  work_date date not null check (work_date >= date '2026-12-26'),
  site_id uuid not null references public.sites(id),
  status text not null check (status in ('deduct','waive')),
  amount bigint not null check (amount between 0 and 99999999999999),
  reason text not null check (length(btrim(reason)) between 1 and 500),
  reviewed_by uuid not null,
  reviewed_at timestamptz not null default now(),
  primary key (employee_id, work_date),
  check ((status = 'waive' and amount = 0) or (status = 'deduct' and amount > 0))
);

alter table payroll_private.salary_eligibility enable row level security;
alter table payroll_private.fixed_absence_decisions enable row level security;
revoke all on payroll_private.salary_eligibility, payroll_private.fixed_absence_decisions
  from public, anon, authenticated, service_role;

create function payroll_private.salary_eligibility_at(p_employee uuid, p_date date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('eligible', e.eligible, 'effectiveFrom', e.effective_from)
  from payroll_private.salary_eligibility e
  where e.employee_id = p_employee and e.effective_from <= p_date
  order by e.effective_from desc limit 1
$$;

create function payroll_private.fixed_absence_at(p_employee uuid, p_site uuid, p_date date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('status', d.status, 'amount', d.amount::text, 'reason', d.reason)
  from payroll_private.fixed_absence_decisions d
  where d.employee_id = p_employee and d.site_id = p_site and d.work_date = p_date
$$;

create function payroll_private.fixed_absence_evidence(p_employee uuid, p_site uuid, p_date date)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select from payroll_private.historical_attendance h
    where h.employee_id = p_employee and h.site_id = p_site
      and h.work_date = p_date and h.attendance_status = 'absent'
  ) and not payroll_private.history_live_conflict(p_employee,p_date)
    and not exists (
      select from public.leave_requests l where l.employee_id = p_employee and l.site_id = p_site
        and l.status = 'approved' and p_date between l.start_date and l.end_date
    )
$$;

revoke all on function payroll_private.salary_eligibility_at(uuid,date),
  payroll_private.fixed_absence_at(uuid,uuid,date), payroll_private.fixed_absence_evidence(uuid,uuid,date)
  from public, anon, authenticated, service_role;

create function public.salary_eligibility_request(p_site uuid, p_action text, p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  worker uuid := nullif(p_payload->>'employeeId', '')::uuid;
  effective date := nullif(p_payload->>'effectiveFrom', '')::date;
  period date := nullif(p_payload->>'month', '')::date;
  today date := (now() at time zone 'Asia/Dhaka')::date;
  next_version date;
  earliest date;
  flag boolean;
  days jsonb := p_payload->'dates';
  workers jsonb := p_payload->'employeeIds';
  decision text := p_payload->>'decision';
  reason text := btrim(coalesce(p_payload->>'reason',''));
  deduction bigint;
  basic bigint;
  work_day date;
  previous jsonb;
begin
  if p_action in ('list','history','absences') then
    perform payroll_private.require_access(actor,p_site,'view');
    if p_action = 'list' then
      return coalesce((
        select jsonb_object_agg(e.id, payroll_private.salary_eligibility_at(e.id,coalesce(effective,today)))
        from public.employees e where e.site_id = p_site
      ), '{}');
    end if;
    if p_action = 'history' then
      if not exists(select from public.employees e where e.id = worker and e.site_id = p_site) then
        raise exception 'This employee is outside your selected location.' using errcode = '42501';
      end if;
      return coalesce((
        select jsonb_agg(jsonb_build_object('eligible',e.eligible,'effectiveFrom',e.effective_from)
          order by e.effective_from desc)
        from payroll_private.salary_eligibility e where e.employee_id = worker
      ), '[]');
    end if;
    if worker is null or extract(day from period) is distinct from 1 then
      raise exception 'Select an employee and payroll month.';
    end if;
    return coalesce((
      select jsonb_agg(jsonb_build_object('date',d.day,
        'decision',payroll_private.fixed_absence_at(worker,p_site,d.day)) order by d.day)
      from payroll_private.day_sites(worker,period,(period + interval '1 month - 1 day')::date) d
      where d.day_site = p_site and not d.collision and d.day < today
        and (payroll_private.salary_eligibility_at(worker,d.day)->>'eligible')::boolean is false
        and payroll_private.fixed_absence_evidence(worker,p_site,d.day)
    ), '[]');
  elsif p_action = 'save' then
    perform payroll_private.require_access(actor,p_site,'structures');
    if effective is null or not isfinite(effective) or effective < date '2026-12-26'
       or jsonb_typeof(p_payload->'eligible') is distinct from 'boolean'
       or jsonb_typeof(workers) is distinct from 'array' then
      raise exception 'Choose an eligibility setting, employees and an effective date from December 26, 2026.';
    end if;
    if jsonb_array_length(workers) not between 1 and 5000 then
      raise exception 'Select between 1 and 5,000 employees.';
    end if;
    flag := (p_payload->>'eligible')::boolean;
    for worker in select distinct value::uuid from jsonb_array_elements_text(workers) order by 1 loop
      perform pg_advisory_xact_lock(hashtextextended(worker::text,12904));
      select e.joining_date into earliest from public.employees e
        where e.id = worker and e.site_id = p_site for update;
      if not found or effective < earliest or not exists (
        select from payroll_private.day_sites(worker,effective,effective) d where d.day_site = p_site and not d.collision
      ) then
        raise exception 'Each employee must belong to this location on the effective date and must have joined by then.';
      end if;
      previous := payroll_private.salary_eligibility_at(worker,effective);
      if previous->>'effectiveFrom' = effective::text and (previous->>'eligible')::boolean = flag then
        continue;
      end if;
      select min(e.effective_from) into next_version from payroll_private.salary_eligibility e
        where e.employee_id = worker and e.effective_from > effective;
      if exists (select from payroll_private.liabilities l where l.employee_id = worker
        and l.month < coalesce(next_version,'infinity'::date) and l.month + interval '1 month' > effective
        and l.status <> 'draft') then
        raise exception 'The effective date overlaps finalized payroll. Select a later date.';
      end if;
      if exists(select from public.employee_transfers t where t.employee_id = worker
        and (t.moved_at at time zone 'Asia/Dhaka')::date >= effective
        and (t.moved_at at time zone 'Asia/Dhaka')::date < coalesce(next_version,'infinity'::date)
        and ((t.from_site_id is not null and not payroll_private.can(actor,t.from_site_id,'structures'))
          or not payroll_private.can(actor,t.to_site_id,'structures'))) then
        raise exception 'Salary setup access is required at each affected transfer location.' using errcode = '42501';
      end if;
      if flag and not exists(select from payroll_private.structures s where s.employee_id = worker
        and s.site_id = p_site and s.effective_from <= effective and s.monthly_minutes > 0) then
        raise exception 'Set the employee’s monthly basic salary and standard monthly hours before choosing hourly pay.';
      end if;
      insert into payroll_private.salary_eligibility(employee_id,effective_from,eligible,site_id,changed_by)
      values(worker,effective,flag,p_site,actor)
      on conflict(employee_id,effective_from) do update set
        eligible = excluded.eligible, site_id = excluded.site_id,
        changed_by = excluded.changed_by, changed_at = now();
      perform payroll_private.audit_event(p_site,actor,'salary_eligibility_saved',worker,
        jsonb_build_object('effectiveFrom',effective,'eligible',flag,'previous',previous));
    end loop;
    return '{}'::jsonb;
  elsif p_action = 'review_absences' then
    perform payroll_private.require_access(actor,p_site,'adjustments');
    if worker is null or extract(day from period) is distinct from 1
      or decision is null or decision not in ('deduct','waive','pending')
      or length(reason) not between 1 and 500 or jsonb_typeof(days) is distinct from 'array' then
      raise exception 'Choose an employee, dates and a decision, and enter a review reason.';
    end if;
    if jsonb_array_length(days) not between 1 and 31 then
      raise exception 'Select at least one absence in the payroll month.';
    end if;
    deduction := case when decision = 'deduct' then payroll_private.amount(p_payload->>'amount') else 0 end;
    if decision = 'deduct' and deduction <= 0 then
      raise exception 'Enter a deduction greater than zero, or choose Waive.';
    end if;
    perform payroll_private.require_draft(worker,period,p_site);
    perform pg_advisory_xact_lock(hashtextextended(worker::text,12904));
    for work_day in select distinct value::date from jsonb_array_elements_text(days) order by 1 loop
      if work_day is null or work_day < date '2026-12-26' or work_day >= today
        or date_trunc('month',work_day)::date <> period or not exists (
          select from payroll_private.day_sites(worker,work_day,work_day) d where d.day_site = p_site and not d.collision
        ) or (payroll_private.salary_eligibility_at(worker,work_day)->>'eligible')::boolean is distinct from false
        or not payroll_private.fixed_absence_evidence(worker,p_site,work_day) then
        raise exception 'One or more dates are outside this month or lack a confirmed fixed-salary absence at this location.';
      end if;
      select s.monthly_basic into basic from payroll_private.structures s where s.employee_id = worker
        and s.site_id = p_site and s.effective_from <= work_day order by s.effective_from desc limit 1;
      if decision = 'deduct' and (basic is null or deduction > basic) then
        raise exception 'A deduction cannot exceed the effective monthly basic salary.';
      end if;
      previous := payroll_private.fixed_absence_at(worker,p_site,work_day);
      if decision = 'pending' then
        delete from payroll_private.fixed_absence_decisions d where d.employee_id = worker and d.work_date = work_day and d.site_id = p_site;
      else
        insert into payroll_private.fixed_absence_decisions(employee_id,work_date,site_id,status,amount,reason,reviewed_by)
        values(worker,work_day,p_site,decision,deduction,reason,actor)
        on conflict(employee_id,work_date) do update set site_id = excluded.site_id, status = excluded.status,
          amount = excluded.amount, reason = excluded.reason, reviewed_by = excluded.reviewed_by, reviewed_at = now();
      end if;
      perform payroll_private.audit_event(p_site,actor,'fixed_absence_reviewed',worker,
        jsonb_build_object('date',work_day,'decision',decision,'amount',deduction::text,'reason',reason,'previous',previous));
    end loop;
    return '{}'::jsonb;
  end if;
  raise exception 'Unknown salary eligibility action.';
end $$;

revoke all on function public.salary_eligibility_request(uuid,text,jsonb) from public, anon, service_role;
grant execute on function public.salary_eligibility_request(uuid,text,jsonb) to authenticated;

-- Extend the installed functions in place. Their existing bodies and grants,
-- including live Night Shift detection and historical evidence, are retained.
do $upgrade$
declare
  original text;
  anchor text;
begin
  original := pg_get_functiondef('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)'::regprocedure);
  if original !~ $pattern$'attendancePolicy'[[:space:]]*,[[:space:]]*coalesce[(]sp[.]policy[[:space:]]*,[[:space:]]*s[.]policy[)]$pattern$
     or strpos(original,'payroll_private.employee_work_policy(')=0
     or original !~ $pattern$jsonb_build_object[(][[:space:]]*'shiftType'[[:space:]]*,[[:space:]]*b[.]shift_type[)]$pattern$
     or strpos(original,'payroll_private.history_live_conflict(')=0
     or strpos(original,'''salaryEligibility''')>0 then
    raise exception 'Unexpected payroll calculation inputs definition.';
  end if;

  -- Match the historical CASE itself, irrespective of the expression that
  -- precedes it or the whitespace used by the installed function.
  anchor := $pattern$[|][|][[:space:]]*case[[:space:]]+when[[:space:]]+hi[.]id[[:space:]]+is[[:space:]]+null[[:space:]]+then[[:space:]]+'[{][}]'::jsonb$pattern$;
  if (select count(*) from regexp_matches(original,anchor,'gi'))<>1 then
    raise exception 'Expected exactly one historical CASE in payroll daily evidence.';
  end if;
  execute regexp_replace(original,anchor,$evidence$|| case when d.day >= date '2026-12-26' then jsonb_build_object(
        'salaryEligibility',payroll_private.salary_eligibility_at(worker,d.day),
        'fixedAbsenceConfirmed',payroll_private.fixed_absence_evidence(worker,d.day_site,d.day),
        'absenceDecision',payroll_private.fixed_absence_at(worker,d.day_site,d.day)
      ) else '{}'::jsonb end \&$evidence$,'i');

  original := pg_get_functiondef('payroll_private.store_calculation(uuid,uuid,uuid,date,text,jsonb,boolean,integer)'::regprocedure);
  anchor := 'perform payroll_private.lock_month(worker,period);';
  if (length(original) - length(replace(original,anchor,''))) <> length(anchor)
     or strpos(original,'fingerprint is distinct from md5(source::text)')=0
     or strpos(original,'existing.revision is distinct from expected_revision')=0
     or strpos(original,'hashtextextended(worker::text,12904)')>0 then
    raise exception 'Unexpected payroll calculation storage definition.';
  end if;
  original := replace(original,anchor,anchor ||
    ' perform pg_advisory_xact_lock(hashtextextended(worker::text,12904));');
  anchor := 'if approve then';
  if (length(original) - length(replace(original,anchor,''))) <> length(anchor) then
    raise exception 'Unexpected payroll approval boundary.';
  end if;
  execute replace(original,anchor,$guard$
  if exists (select from jsonb_array_elements(source->'days') d where (d->>'date')::date >= date '2026-12-26')
    and result->'calculationVersion' is distinct from '3'::jsonb then
    raise exception 'This payroll period requires the updated salary calculation.';
  end if;
  if approve then
    if exists (select from jsonb_array_elements(source->'days') d
      where (d->>'date')::date >= date '2026-12-26'
        and (d->>'salaryEligibility' is null or
          (d->'salaryEligibility'->'eligible'='false'::jsonb
            and d->'fixedAbsenceConfirmed'='true'::jsonb and d->>'absenceDecision' is null))) then
      raise exception 'Configure overtime eligibility and review unauthorized absences before approval.';
    end if;
  $guard$);

  original := pg_get_functiondef('public.payroll_import_reviewed_rows(uuid,jsonb)'::regprocedure);
  anchor := $token$result := result || jsonb_build_array(jsonb_build_object('index',row_num-1,'status','saved'));$token$;
  if (length(original) - length(replace(original,anchor,''))) <> length(anchor)
     or strpos(original,'perform payroll_private.route(')=0
     or strpos(original,'''already_saved''')=0
     or strpos(original,'''overtimeEligible''')>0 then
    raise exception 'Unexpected reviewed salary import boundary.';
  end if;
  execute replace(original,anchor,$import$
      if import_mode = 'structures' and row_item ? 'overtimeEligible' then
        perform public.salary_eligibility_request(p_site,'save',jsonb_build_object(
          'employeeIds',jsonb_build_array(row_item->>'employeeId'),
          'effectiveFrom',row_item->>'effectiveFrom','eligible',row_item->'overtimeEligible'
        ));
      end if;
  $import$ || anchor);
end $upgrade$;

-- Equal break clocks represent a continuous shift. Existing paid and unpaid
-- schedules keep their original arithmetic and approval restrictions.
create or replace function payroll_private.night_shift_schedule(p jsonb) returns int[]
language plpgsql immutable set search_path = '' as $$
declare v jsonb := p->'nightShift'; mins int[]; i int;
begin
  if v is null then
    return array[1200,1440,1500,case when p->'nightBreakPaid'='true'::jsonb then 1680 else 1740 end];
  end if;
  if jsonb_typeof(v) <> 'object' or exists(select from unnest(array['start','breakStart','breakEnd','end']) k
    where coalesce(v->>k,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then return null; end if;
  mins := array(select extract(epoch from (v->>k)::time)::int/60
    from unnest(array['start','breakStart','breakEnd','end']) with ordinality t(k,n) order by n);
  if mins[1]<720 or mins[4]>=720 then return null; end if;
  for i in 2..4 loop
    if mins[i]<mins[1] then mins[i]:=mins[i]+1440; end if;
    if mins[i]<mins[i-1] or (mins[i]=mins[i-1] and i<>3) then return null; end if;
  end loop;
  return mins;
end $$;

create or replace function payroll_private.site_break_is_paid(policy jsonb, shift text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce((policy->(case when shift='night' then 'nightBreakPaid' else 'dayBreakPaid' end))='true'::jsonb,false)
    or coalesce(shift='night' and policy->'nightShift'->>'breakStart'=policy->'nightShift'->>'breakEnd',false)
$$;

create function payroll_private.site_salary_shift_defaults(p_policy jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select p_policy || jsonb_build_object(
    'morningOpen','06:30','morningStart','07:00','morningEnd','12:00',
    'afternoonOpen','13:30','afternoonStart','14:00','regularEnd','17:00',
    'overtimeThreshold','17:00','overtimeMethod','from_regular_end',
    'dayBreakPaid',false,'workedBreakOvertime',true,'normalRateOvertime',true
  ) || case when p_policy ? 'nightShift' then '{}'::jsonb
    else '{"nightShift":{"start":"20:00","breakStart":"00:00","breakEnd":"01:00","end":"04:00"},"nightBreakPaid":true}'::jsonb end
$$;

create function payroll_private.default_new_site_salary_shifts()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.department = 'site_office' and new.policy = '{}'::jsonb
     and (now() at time zone 'Asia/Dhaka')::date >= date '2026-12-26' then
    new.policy := payroll_private.site_salary_shift_defaults(new.policy);
  end if;
  return new;
end $$;

revoke all on function payroll_private.site_salary_shift_defaults(jsonb),
  payroll_private.default_new_site_salary_shifts() from public, anon, authenticated, service_role;
create trigger site_salary_shift_defaults before insert on public.sites
  for each row execute function payroll_private.default_new_site_salary_shifts();

-- Preserve the fallback in effect before the cutover, including installations
-- whose first previous version is scheduled in the future.
insert into public.site_policy_versions(site_id,policy,working_days,effective_from)
select s.id,coalesce(v.policy,s.policy),coalesce(v.working_days,s.working_days),date '0001-01-01'
from public.sites s left join lateral (
  select p.policy,p.working_days from public.site_policy_versions p where p.site_id=s.id
  order by p.effective_from,p.created_at desc,p.id limit 1
) v on true
where s.department = 'site_office' and not exists (
  select from public.site_policy_versions p where p.site_id=s.id and p.effective_from < date '2026-12-26'
);

insert into public.site_policy_versions(site_id,policy,working_days,effective_from)
select s.id, payroll_private.site_salary_shift_defaults(v.policy),
  v.working_days, date '2026-12-26'
from public.sites s join lateral (
  select p.policy,p.working_days from public.site_policy_versions p where p.site_id=s.id and p.effective_from < date '2026-12-26'
  order by p.effective_from desc,p.created_at desc,p.id limit 1
) v on true
where s.department = 'site_office' and not exists (
  select from public.site_policy_versions p where p.site_id=s.id and p.effective_from=date '2026-12-26'
    and (p.policy ? 'morningStart' or p.policy ? 'nightShift')
);

commit;

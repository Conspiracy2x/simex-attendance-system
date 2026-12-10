alter table payroll_private.historical_attendance
  add column source text not null default 'excel' check (source in ('excel','manual')),
  add column punches jsonb check (punches is null or jsonb_typeof(punches)='object'),
  add column remarks text not null default '' check (length(remarks)<=500);

create function payroll_private.reviewed_punch_minutes(p jsonb) returns integer
language plpgsql immutable set search_path='' as $$
declare mi int; mo int; ai int; fo int;
begin
  if jsonb_typeof(p) is distinct from 'object' or exists(
    select from jsonb_each(p) x where x.key not in ('mi','mo','ai','fo')
      or (x.value<>'null'::jsonb and (jsonb_typeof(x.value)<>'number' or x.value::text !~ '^[0-9]{1,4}$'))
  ) then return -1; end if;
  mi:=(p->>'mi')::int; mo:=(p->>'mo')::int; ai:=(p->>'ai')::int; fo:=(p->>'fo')::int;
  if (mi is null)<>(mo is null) or (ai is null)<>(fo is null)
    or mi<0 or ai<0 or mo>1439 or fo>1439 or mo<=mi or fo<=ai or ai<mo
    or (mi is null and ai is null) then return -1; end if;
  return coalesce(mo-mi,0)+coalesce(fo-ai,0);
end $$;
revoke all on function payroll_private.reviewed_punch_minutes(jsonb) from public,anon,authenticated,service_role;

-- Keep one payroll input row per worker/date and give live evidence precedence.
create function public.reviewed_attendance_days(p_site uuid,p_from date,p_to date,p_worker uuid default null,
  p_after_date date default null,p_after_worker uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or p_site is null or not public.can_access_site(p_site) then
    raise exception 'Site attendance access required.' using errcode='42501'; end if;
  if p_from is null or p_to is null or p_to-p_from not between 0 and 92 then
    raise exception 'Select up to 93 days.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.date,x."employeeId") from (
    select h.employee_id as "employeeId",h.work_date as date,h.source,h.punches,h.remarks,
      h.regular_minutes as "regularMinutes",h.additional_minutes as "additionalMinutes",
      h.overtime_minutes as "overtimeMinutes",h.attendance_status as status
    from payroll_private.historical_attendance h
    where h.site_id=p_site and h.work_date between p_from and p_to and (p_worker is null or h.employee_id=p_worker)
      and (p_after_date is null or (h.work_date,h.employee_id)>(p_after_date,p_after_worker))
      and not payroll_private.history_live_conflict(h.employee_id,h.work_date)
    order by h.work_date,h.employee_id limit 1000
  ) x),'[]');
end $$;
revoke all on function public.reviewed_attendance_days(uuid,date,date,uuid,date,uuid) from public,anon,service_role;
grant execute on function public.reviewed_attendance_days(uuid,date,date,uuid,date,uuid) to authenticated;

create function public.historical_salary_totals(p_site uuid,p_month date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform payroll_private.require_access(auth.uid(),p_site,'view');
  return (select jsonb_build_object('employees',count(*),'net',coalesce(sum(l.net),0)::text,
    'gross',sum((l.calculation->>'gross')::numeric)::text,
    'grossKnown',count(l.calculation->>'gross'))
    from payroll_private.liabilities l where l.site_id=p_site and l.month=p_month and l.status='historical'
      and payroll_private.can_scope(auth.uid(),l.site_id,l.scope_sites,'view'));
end $$;
revoke all on function public.historical_salary_totals(uuid,date) from public,anon,service_role;
grant execute on function public.historical_salary_totals(uuid,date) to authenticated;

create or replace function public.historical_attendance_request(p_site uuid, p_month date, p_action text, p_rows jsonb default '[]', p_overtime_reviewed boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); last_day date; row_data record; result jsonb := '[]';
  reason text; duplicate boolean; inserted integer := 0;
  manual boolean := p_action in ('manual_check','manual_save','manual_roster');
  today date := (now() at time zone 'Asia/Dhaka')::date;
  punch_minutes int;
  reviewed boolean := coalesce(p_overtime_reviewed,false);
begin
  if manual then
    if actor is null or p_site is null or not public.is_site_admin() then
      raise exception 'Site administrator access is required for manual attendance.' using errcode='42501'; end if;
    p_action := substr(p_action,8);
  else
    perform payroll_private.require_access(actor,p_site,'import');
  end if;
  if p_month is null or extract(day from p_month)<>1
    or (not manual and p_month>=date_trunc('month',today)::date)
    or (manual and p_month>date_trunc('month',today)::date) then
    raise exception 'Select a completed month.';
  end if;
  last_day := (p_month+interval '1 month - 1 day')::date;

  if p_action='roster' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'code',e.employee_code,'name',e.full_name,'teamId',case when e.site_id=p_site then e.team_id end) order by e.full_name,e.id)
      from public.employees e
      where (e.site_id=p_site or exists (select from public.employee_transfers t where t.employee_id=e.id and p_site in (t.from_site_id,t.to_site_id)))
        and exists (select from payroll_private.day_sites(e.id,greatest(p_month,e.joining_date),last_day) d
          where d.day_site=p_site and not d.collision)), '[]');
  elsif p_action='saved' then
    return coalesce((select jsonb_agg(to_jsonb(q) order by q.name,q.id) from
      (select e.id, e.full_name as name, e.employee_code as code, count(h.id)::int as days,
        (select r.net::text from payroll_private.historical_payroll_reference r
          where r.employee_id=e.id and r.month=p_month and r.site_id=p_site) as reference,
        (select l.net::text from payroll_private.liabilities l
          where l.employee_id=e.id and l.month=p_month and l.site_id=p_site and l.status='historical') as archived
      from payroll_private.historical_attendance h join public.employees e on e.id=h.employee_id
      where h.site_id=p_site and h.work_date between p_month and last_day group by e.id) q), '[]');
  end if;

  if p_action is null or p_action not in ('check','save') or jsonb_typeof(p_rows) is distinct from 'array'
    or jsonb_array_length(p_rows) not between 1 and 2000 then
    raise exception 'Select 1 to 2,000 attendance rows per batch.';
  end if;
  if p_action='save' and reviewed then
    perform payroll_private.require_access(actor,p_site,'approve');
  end if;
  if p_action='save' then
    for row_data in select distinct (x.value->>'employeeId')::uuid as worker
      from jsonb_array_elements(p_rows) x order by worker loop
      perform payroll_private.lock_month(row_data.worker,p_month);
    end loop;
  end if;

  for row_data in
    with source as (
      select x.ordinality as line, (x.value->>'employeeId')::uuid as worker,
        (x.value->>'date')::date as work_date, (x.value->>'regularMinutes')::int as regular,
        (x.value->>'additionalMinutes')::int as additional, (x.value->>'overtimeMinutes')::int as overtime,
        x.value->>'status' as status, x.value->>'reference' as reference,
        nullif(x.value->'punches','null'::jsonb) as punches, btrim(coalesce(x.value->>'remarks','')) as remarks
      from jsonb_array_elements(p_rows) with ordinality x
    )
    select source.*, count(*) over (partition by worker,work_date)>1 as repeated
    from source order by line
  loop
    reason := null;
    punch_minutes := case when row_data.punches is not null then payroll_private.reviewed_punch_minutes(row_data.punches) end;
    select exists(select from payroll_private.historical_attendance h
      where h.employee_id=row_data.worker and h.work_date=row_data.work_date) into duplicate;
    if row_data.repeated then
      reason := 'This employee and date appear more than once in the selection.';
    elsif row_data.work_date is null or row_data.work_date not between p_month and last_day or row_data.work_date>=today then
      reason := 'Use a date in the selected month.';
    elsif length(row_data.remarks)>500 or (manual and length(row_data.remarks)<5) then
      reason := 'Enter a reason of 5 to 500 characters for manual attendance.';
    elsif punch_minutes is not null and (punch_minutes<=0 or row_data.regular is distinct from punch_minutes
        or row_data.additional<>0 or row_data.overtime<>0) then
      reason := 'Enter complete, ordered shift times, or enter working hours without shift times.';
    elsif manual and row_data.reference is not null then
      reason := 'Add salary comparison amounts through the salary or Excel import.';
    elsif row_data.status='leave' and not exists (select from public.leave_requests l
      where l.site_id=p_site and l.employee_id=row_data.worker and l.status='approved'
        and row_data.work_date between l.start_date and l.end_date) then
      reason := 'An approved leave request is required for this date.';
    elsif row_data.regular is null or row_data.additional is null or row_data.overtime is null
      or row_data.regular not between 0 and 1440 or row_data.additional not between 0 and 1440 or row_data.overtime not between 0 and 1440
      or row_data.regular+row_data.additional+row_data.overtime>1440 or row_data.status is null
      or row_data.status not in ('present','half_day','absent','leave','holiday','rest_day')
      or ((row_data.regular+row_data.additional+row_data.overtime>0) <> (row_data.status in ('present','half_day'))) then
      reason := 'Check the hours and attendance status. A day can have at most 24 hours.';
    elsif row_data.reference is not null and row_data.reference !~ '^[0-9]{1,14}$' then
      reason := 'Use a valid nonnegative monthly payable amount.';
    elsif not exists (select from public.employees e
      cross join lateral payroll_private.day_sites(e.id,row_data.work_date,row_data.work_date) d
      where e.id=row_data.worker and d.day_site=p_site and not d.collision
        and (e.joining_date is null or e.joining_date<=row_data.work_date)) then
      reason := 'The employee was outside this site or had not joined on that date.';
    elsif payroll_private.history_live_conflict(row_data.worker,row_data.work_date) then
      reason := 'Live attendance or a correction already exists on this date.';
    elsif duplicate then
      reason := 'Historical attendance already exists on this date.';
    elsif exists(select from payroll_private.liabilities l where l.employee_id=row_data.worker and l.month=p_month
      and l.status not in ('draft','historical')) then
      reason := 'Payroll is already approved or paid for this employee and month.';
    elsif row_data.reference is not null and exists(select from payroll_private.historical_payroll_reference r
      where r.employee_id=row_data.worker and r.month=p_month and (r.site_id<>p_site or r.net<>row_data.reference::bigint)) then
      reason := 'A different comparison total already exists for this employee and month.';
    end if;
    if reason is not null and p_action='save' then
      raise exception 'Row %: % Nothing in this batch was saved.', row_data.line, reason;
    elsif reason is null and p_action='save' then
      insert into payroll_private.historical_attendance(site_id,employee_id,work_date,
        regular_minutes,additional_minutes,overtime_minutes,attendance_status,overtime_reviewed,reviewed_by,source,punches,remarks)
      values (p_site,row_data.worker,row_data.work_date,row_data.regular,row_data.additional,row_data.overtime,
        row_data.status,reviewed and row_data.overtime>0,actor,
        case when manual then 'manual' else 'excel' end,row_data.punches,row_data.remarks);
      if row_data.reference is not null then
        insert into payroll_private.historical_payroll_reference(site_id,employee_id,month,net,reviewed_by)
        values(p_site,row_data.worker,p_month,row_data.reference::bigint,actor)
        on conflict (employee_id,month) do nothing;
      end if;
      inserted := inserted+1;
    end if;
    if p_action='check' then result := result || jsonb_build_array(reason); end if;
  end loop;
  if p_action='check' then return result; end if;
  perform payroll_private.audit_event(p_site,actor,case when manual then 'manual_attendance_recorded' else 'historical_attendance_import' end,null,
    jsonb_build_object('month',p_month,'rows',inserted,'overtimeReviewed',reviewed));
  return jsonb_build_object('saved',inserted);
end $$;

create or replace function payroll_private.calculation_inputs(actor uuid, site uuid, worker uuid, period date, cap payroll_private.capability)
returns jsonb language plpgsql stable set search_path = '' as $$
declare last_day date; first_day date; today date := (now() at time zone 'Asia/Dhaka')::date;
  employee public.employees%rowtype; evidence jsonb; anchor uuid; covered uuid[];
begin
  perform payroll_private.require_access(actor,site,cap);
  if period is null or extract(day from period)<>1 or period>date_trunc('month',today)::date then
    raise exception 'Choose a current or past payroll month.';
  end if;
  select * into employee from public.employees e where e.id=worker;
  if not found then raise exception 'Employee is unavailable for payroll.'; end if;
  last_day := (period + interval '1 month - 1 day')::date;
  first_day := greatest(period,employee.joining_date);
  select l.site_id into anchor from payroll_private.liabilities l where l.employee_id=worker and l.month=period;
  if anchor is null then
    select d.day_site into anchor from payroll_private.day_sites(worker,first_day,last_day) d order by d.day limit 1;
  end if;
  select array_agg(distinct x.site_id order by x.site_id) into covered from (
    select day_site as site_id from payroll_private.day_sites(worker,first_day,last_day)
    union all select anchor
    union all select r.site_id from public.attendance_records r
      where r.employee_id=worker and r.work_date between first_day and last_day and r.status in ('confirmed','pending')
    union all select c.site_id from public.attendance_corrections c
      where c.employee_id=worker and c.work_date between first_day and last_day and c.status in ('approved','pending')
    union all select a.site_id from payroll_private.adjustments a where a.employee_id=worker and a.month=period
    union all select a.site_id from payroll_private.advances a join payroll_private.repayments r on r.advance_id=a.id
      where a.employee_id=worker and r.month=period
  ) x where x.site_id is not null;
  if first_day>last_day or not coalesce(site=any(covered),false) or
    not payroll_private.can_scope(actor,anchor,covered,cap) then
    raise exception 'Payroll access is required for all sites contributing to this employee and month.' using errcode='42501';
  end if;

  with days as (
    select * from payroll_private.day_sites(worker,first_day,least(last_day,today))
  ), source_events as (
    select r.site_id,r.work_date,r.event,r.recorded_at as event_time,r.id,0 as priority,r.recorded_at as decided
    from public.attendance_records r join public.attendance_batches b on b.id=r.batch_id
    where r.employee_id=worker and r.site_id=any(covered) and r.work_date between first_day and last_day
      and r.status='confirmed' and (b.gps_verified or b.exception_status='approved')
    union all
    select c.site_id,c.work_date,c.event,case when not c.remove then c.proposed_time end,c.id,1,c.reviewed_at
    from public.attendance_corrections c where c.employee_id=worker and c.site_id=any(covered)
      and c.work_date between first_day and last_day and c.status='approved'
  ), events as (
    select distinct on(site_id,work_date,event) * from source_events
    order by site_id,work_date,event,priority desc,decided desc nulls last,id
  ), day_inputs as (
    select d.day, jsonb_build_object(
      'date',d.day,'siteId',d.day_site,'collision',d.collision,
      'payrollPolicy',case when pp.id is not null then to_jsonb(pp) || jsonb_build_object('overtime_fixed',pp.overtime_fixed::text) end,'attendancePolicy',coalesce(sp.policy,s.policy),
      'workingDays',coalesce(sp.working_days,s.working_days),'attendancePolicyId',sp.id,
      'events', coalesce((select jsonb_object_agg(v.event,v.event_time order by v.event) from events v where v.work_date=d.day and v.site_id=d.day_site),'{}'),
      'evidence', coalesce((select jsonb_agg(jsonb_build_array(v.event,v.id,v.priority) order by v.event) from events v where v.work_date=d.day and v.site_id=d.day_site),'[]'),
      'holidays',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'kind',h.kind) order by h.id)
        from public.holidays h where h.day=d.day and (h.site_id=d.day_site or h.site_id is null)),'[]'),
      'leave',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'type',l.leave_type,'halfDay',l.half_day) order by l.id)
        from public.leave_requests l where l.site_id=d.day_site and l.employee_id=worker and
          l.status='approved' and d.day between l.start_date and l.end_date),'[]'),
      'overtime', (select jsonb_build_object('id',o.id,'status',o.status,'minutes',o.minutes)
        from public.overtime_approvals o where o.site_id=d.day_site and o.employee_id=worker and o.work_date=d.day),
      'pending', exists(select from public.attendance_records r join public.attendance_batches b on b.id=r.batch_id
        where r.employee_id=worker and r.work_date=d.day and
          (r.status='pending' or (r.status='confirmed' and not b.gps_verified and b.exception_status is distinct from 'approved'
            and not exists(select from events v where v.work_date=r.work_date and v.site_id=d.day_site and v.event=r.event and v.priority=1))))
        or exists(select from public.attendance_corrections c where c.employee_id=worker
          and c.work_date=d.day and c.status='pending')
    ) || case
      when hi.id is null then '{}'::jsonb
      when hi.site_id<>d.day_site or payroll_private.history_live_conflict(worker,d.day)
        then jsonb_build_object('historicalConflict',true)
      else jsonb_build_object('historical',jsonb_build_object(
        'id',hi.id,'regularMinutes',hi.regular_minutes,'additionalMinutes',hi.additional_minutes,
        'overtimeMinutes',hi.overtime_minutes,'status',hi.attendance_status,'overtimeReviewed',hi.overtime_reviewed) ||
        case when hi.punches is not null or hi.source='manual'
          then jsonb_build_object('source',hi.source,'punches',hi.punches) else '{}'::jsonb end)
      end as item
    from days d join public.sites s on s.id=d.day_site
    left join payroll_private.historical_attendance hi on hi.employee_id=worker and hi.work_date=d.day
    left join lateral (
      select p.id,p.policy,p.working_days from public.site_policy_versions p where p.site_id=d.day_site
      order by (p.effective_from<=d.day) desc,
        case when p.effective_from<=d.day then p.effective_from end desc,
        p.effective_from,p.created_at desc,p.id limit 1
    ) sp on true
    left join lateral (
      select * from payroll_private.policies p where p.site_id=d.day_site and p.effective_from<=d.day
      order by p.effective_from desc limit 1
    ) pp on true
  )
  select jsonb_build_object(
    'employeeId',worker,'siteId',anchor,'scope',covered,'month',period,'today',today,
    'calendarDays',extract(day from last_day),'firstDay',first_day,'lastDay',last_day,
    'versions',coalesce((select jsonb_agg(to_jsonb(v) || jsonb_build_object(
        'monthly_basic',v.monthly_basic::text,'hourly_rate',v.hourly_rate::text,'daily_rate',v.daily_rate::text,
        'overtime_rate',v.overtime_rate::text) order by v.effective_from,v.id)
      from payroll_private.structures v where v.employee_id=worker and v.site_id=any(covered) and v.effective_from<=last_day),'[]'),
    'days',coalesce((select jsonb_agg(i.item order by i.day) from day_inputs i),'[]'),
    'adjustments',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'siteId',a.site_id,'kind',a.kind,'amount',a.amount::text,'reason',a.reason) order by a.id)
      from payroll_private.adjustments a where a.site_id=any(covered) and a.employee_id=worker and a.month=period),'[]'),
    'repayments',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'advanceId',a.id,'siteId',a.site_id,'kind','advance','amount',r.amount::text,'reason','Salary advance repayment') order by r.id)
      from payroll_private.repayments r join payroll_private.advances a on a.id=r.advance_id
      where a.site_id=any(covered) and a.employee_id=worker and r.month=period and r.liability_id is null),'[]'),
    'allocations',coalesce((select jsonb_agg(jsonb_build_object('projectId',a.project_id,'method',a.method,'weight',a.weight::text) order by a.project_id)
      from payroll_private.allocations a join payroll_private.liabilities l on l.id=a.liability_id
      where l.site_id=anchor and l.employee_id=worker and l.month=period),'[]')
  ) into evidence;
  return evidence;
end $$;

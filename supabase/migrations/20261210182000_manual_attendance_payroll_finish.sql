-- Manual punch intervals are classified with the site's effective attendance schedule.
create function payroll_private.manual_work_minutes(p jsonb, policy jsonb) returns integer[]
language plpgsql immutable set search_path='' as $$
declare
  shifts int; morning_in int; morning_out int; afternoon_in int; final_out int; ot_start int; ot_end int;
  first_start int; first_end int; second_start int; second_end int; threshold int; overtime_floor int;
  parts int[]; regular int := 0; overtime int := 0; total int; interval_start int; interval_end int;
begin
  shifts := payroll_private.reviewed_punch_minutes(p - 'oi' - 'oo');
  if shifts < 1 or exists(select from jsonb_each(p) x where x.key in ('oi','oo')
      and x.value<>'null'::jsonb and (jsonb_typeof(x.value)<>'number' or x.value::text !~ '^[0-9]{1,4}$')) then
    return null;
  end if;
  morning_in := (p->>'mi')::int; morning_out := (p->>'mo')::int;
  afternoon_in := (p->>'ai')::int; final_out := (p->>'fo')::int;
  ot_start := (p->>'oi')::int; ot_end := (p->>'oo')::int;
  if (ot_start is null)<>(ot_end is null) or ot_start<coalesce(final_out,morning_out)
    or ot_end<=ot_start or ot_end>=1440 then return null; end if;
  first_start := extract(epoch from coalesce(policy->>'morningStart','07:00')::time)::int/60;
  first_end := extract(epoch from coalesce(policy->>'morningEnd','12:00')::time)::int/60;
  second_start := extract(epoch from coalesce(policy->>'afternoonStart','14:00')::time)::int/60;
  second_end := extract(epoch from coalesce(policy->>'regularEnd','17:00')::time)::int/60;
  threshold := extract(epoch from coalesce(policy->>'overtimeThreshold','17:30')::time)::int/60;
  overtime_floor := greatest(second_end,
    case when policy->>'overtimeMethod'='from_regular_end' then second_end else threshold end);
  total := shifts + coalesce(ot_end-ot_start,0);
  foreach parts slice 1 in array array[[morning_in,morning_out],[afternoon_in,final_out],[ot_start,ot_end]] loop
    interval_start := parts[1]; interval_end := parts[2];
    if interval_start is not null then
      regular := regular + greatest(0,least(interval_end,first_end)-greatest(interval_start,first_start))
        + greatest(0,least(interval_end,second_end)-greatest(interval_start,second_start));
      if interval_end>threshold then
        overtime := overtime + greatest(0,interval_end-greatest(interval_start,overtime_floor));
      end if;
    end if;
  end loop;
  return array[regular,total-regular-overtime,overtime];
end $$;
revoke all on function payroll_private.manual_work_minutes(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function public.historical_attendance_request(p_site uuid, p_month date, p_action text, p_rows jsonb default '[]', p_overtime_reviewed boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); last_day date; row_data record; result jsonb := '[]';
  reason text; duplicate boolean; inserted integer := 0;
  manual boolean := p_action in ('manual_check','manual_save','manual_roster');
  today date := (now() at time zone 'Asia/Dhaka')::date;
  punch_minutes int; location jsonb; gps_summary jsonb;
  site_row public.sites%rowtype;
  lat double precision; lng double precision; accuracy double precision; captured double precision;
  distance double precision; local_now timestamp := now() at time zone 'Asia/Dhaka';
  minute_now int := extract(hour from local_now)::int*60+extract(minute from local_now)::int;
  policy jsonb; amount_parts integer[];
  reviewed boolean := coalesce(p_overtime_reviewed,false);
begin
  if manual then
    if actor is null or p_site is null or not public.is_site_admin() or not public.can_access_site(p_site) then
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
  if manual and reviewed then raise exception 'Manual overtime follows the normal payroll approval rules.'; end if;
  if manual and exists(select from jsonb_array_elements(p_rows) x where (x->>'date')::date=today) then
    if exists(select from jsonb_array_elements(p_rows) x where (x->>'date')::date is distinct from today) then
      raise exception 'Review current-day and historical entries in separate batches.';
    end if;
    select * into site_row from public.sites where id=p_site;
    location := p_rows->0->'location';
    lat := (location->>'latitude')::double precision;
    lng := (location->>'longitude')::double precision;
    accuracy := (location->>'accuracy')::double precision;
    captured := (location->>'takenAt')::double precision / 1000;
    if site_row.status is distinct from 'active' or site_row.latitude is null or site_row.longitude is null
      or lat is null or lat not between -90 and 90 or lng is null or lng not between -180 and 180
      or accuracy is null or accuracy not between 0 and site_row.max_gps_accuracy_m
      or captured is null or extract(epoch from clock_timestamp())-captured not between -5 and 600 then
      raise exception 'Check for a recent, accurate location inside the active site.';
    end if;
    distance := public.geo_distance_m(site_row.latitude,site_row.longitude,lat,lng);
    if (case when site_row.boundary_type='polygon'
          then jsonb_array_length(site_row.polygon)>=3 and public.point_in_polygon(lat,lng,site_row.polygon)
          else distance<=site_row.radius_m end) is distinct from true then
      raise exception 'You are outside the site boundary.';
    end if;
    gps_summary := jsonb_build_object('verified',true,'accuracyM',round(accuracy),'distanceM',round(distance),
      'capturedAt',to_timestamp(captured));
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
    amount_parts := null;
    if manual and row_data.punches is not null then
      select coalesce(v.policy,s.policy) into policy from public.sites s
      left join lateral (select p.policy from public.site_policy_versions p where p.site_id=s.id
        order by (p.effective_from<=row_data.work_date) desc,
          case when p.effective_from<=row_data.work_date then p.effective_from end desc,
          p.effective_from,p.created_at desc,p.id limit 1) v on true
      where s.id=p_site;
      amount_parts := payroll_private.manual_work_minutes(row_data.punches,policy);
      punch_minutes := coalesce(amount_parts[1]+amount_parts[2]+amount_parts[3],-1);
    else
      punch_minutes := case when row_data.punches is not null then payroll_private.reviewed_punch_minutes(row_data.punches) end;
    end if;
    select exists(select from payroll_private.historical_attendance h
      where h.employee_id=row_data.worker and h.work_date=row_data.work_date) into duplicate;
    if row_data.repeated then
      reason := 'This employee and date appear more than once in the selection.';
    elsif row_data.work_date is null or row_data.work_date not between p_month and last_day or row_data.work_date>today or (not manual and row_data.work_date=today) then
      reason := 'Use a date in the selected month.';
    elsif manual and row_data.work_date=today and (row_data.status='absent'
        or (row_data.status in ('present','half_day') and (row_data.punches is null
          or exists(select from jsonb_each_text(row_data.punches) t where t.value ~ '^[0-9]{1,4}$'
            and t.value::int>minute_now)))) then
      reason := 'For today, use completed shift times or approved leave. Record absence after the day ends.';
    elsif length(row_data.remarks)>500 or (manual and length(row_data.remarks)<5) then
      reason := 'Enter a reason of 5 to 500 characters for manual attendance.';
    elsif punch_minutes is not null and (punch_minutes<=0 or row_data.regular is distinct from coalesce(amount_parts[1],punch_minutes)
        or row_data.additional is distinct from coalesce(amount_parts[2],0)
        or row_data.overtime is distinct from coalesce(amount_parts[3],0)) then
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
        and (row_data.work_date<today or e.status='active')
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
    jsonb_build_object('month',p_month,'rows',inserted,'overtimeReviewed',reviewed) || case when gps_summary is not null then
      jsonb_build_object('gps',gps_summary) else '{}'::jsonb end);
  return jsonb_build_object('saved',inserted);
end $$;

-- Only the verified server may retrieve inputs for the one-day read-only salary estimate.
create function public.manual_salary_inputs(p_actor uuid,p_site uuid,p_worker uuid,p_date date)
returns jsonb language sql stable security definer set search_path='' as $$
  select payroll_private.calculation_inputs(p_actor,p_site,p_worker,date_trunc('month',p_date)::date,'view')
$$;
revoke all on function public.manual_salary_inputs(uuid,uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.manual_salary_inputs(uuid,uuid,uuid,date) to service_role;

-- Keep financial history and existing read paths. Retire obsolete writes at the API.
alter function payroll_private.route(uuid,text,jsonb) rename to route_existing;
revoke execute on function payroll_private.route_existing(uuid,text,jsonb) from public,anon,authenticated,service_role;
create function payroll_private.route(site uuid,operation text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation in ('allocate','reverse_payment','amend') then
    raise exception 'This payroll action has been retired.';
  end if;
  return payroll_private.route_existing(site,operation,payload);
end $$;
revoke all on function payroll_private.route(uuid,text,jsonb) from public,anon,service_role;
grant execute on function payroll_private.route(uuid,text,jsonb) to authenticated;

create or replace function public.payroll_request(site uuid, operation text, payload jsonb default '{}')
returns jsonb language sql set search_path='' as $$
  select payroll_private.route(site,operation,payload)
$$;

create function payroll_private.full_balance_payment() returns trigger
language plpgsql set search_path='' as $$
declare remaining bigint;
begin
  select net-paid into remaining from payroll_private.liabilities where id=new.liability_id for update;
  if new.reverses is not null or new.amount is distinct from remaining then
    raise exception 'Record the full outstanding salary balance.';
  end if;
  return new;
end $$;
revoke all on function payroll_private.full_balance_payment() from public,anon,authenticated,service_role;
create trigger full_balance_payment before insert on payroll_private.payments
for each row execute function payroll_private.full_balance_payment();

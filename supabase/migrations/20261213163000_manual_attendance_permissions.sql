begin;

-- New location-scoped permission. No grants are seeded.
create table payroll_private.manual_attendance_access (
  site_id uuid not null references public.sites(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (site_id,user_id)
);
create index manual_attendance_access_user_idx on payroll_private.manual_attendance_access(user_id);
alter table payroll_private.manual_attendance_access enable row level security;
revoke all on payroll_private.manual_attendance_access from public,anon,authenticated,service_role;

create function payroll_private.can_record_manual_attendance(p_actor uuid,p_site uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(
    select from public.account_access a join auth.users u on u.id=a.user_id
    join public.sites s on s.id=p_site
    where a.user_id=p_actor and a.status='active' and u.email_confirmed_at is not null
      and s.department in ('site_office','head_office') and public.has_work_location(p_actor,p_site)
      and (public.has_role(p_actor,'developer') or (
        (public.has_role(p_actor,'admin') or public.has_role(p_actor,'manager'))
        and exists(select from payroll_private.manual_attendance_access g
          where g.site_id=p_site and g.user_id=p_actor)
      ))
  );
$$;
revoke all on function payroll_private.can_record_manual_attendance(uuid,uuid) from public,anon,authenticated,service_role;

-- Staff can check their own effective permission. Developers can also read, grant or revoke.
create function public.manual_attendance_permission(p_site uuid,p_user uuid default null,p_enabled boolean default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  previous boolean;
  eligible boolean;
begin
  if p_user is null and p_enabled is null then
    return jsonb_build_object('allowed',payroll_private.can_record_manual_attendance(actor,p_site));
  end if;
  if p_user is null or not public.has_role(actor,'developer')
    or not payroll_private.can_record_manual_attendance(actor,p_site) then
    raise exception 'Developer access to this work location is required.' using errcode='42501';
  end if;
  if not exists(select from public.account_access where user_id=p_user)
    or exists(select from public.user_roles where user_id=p_user and role='developer') then
    raise exception 'Choose an Admin or Manager account.';
  end if;
  if p_enabled is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_site::text||':'||p_user::text,1467));
  end if;
  select exists(select from payroll_private.manual_attendance_access
    where site_id=p_site and user_id=p_user) into previous;
  eligible := exists(
    select from public.account_access a join auth.users u on u.id=a.user_id
    where a.user_id=p_user and a.status='active' and u.email_confirmed_at is not null
      and public.has_work_location(p_user,p_site)
      and (public.has_role(p_user,'admin') or public.has_role(p_user,'manager'))
  );
  if p_enabled is true and not eligible then
    raise exception 'Activate and verify this account and give it work location access first.' using errcode='42501';
  end if;
  if p_enabled is not null and p_enabled is distinct from previous then
    if p_enabled then
      insert into payroll_private.manual_attendance_access(site_id,user_id) values(p_site,p_user);
    else
      delete from payroll_private.manual_attendance_access where site_id=p_site and user_id=p_user;
    end if;
    insert into public.audit_logs(actor_id,action,subject_id,details)
      values(actor,'manual_attendance_permission_changed',p_user,jsonb_build_object('site',p_site,'enabled',p_enabled));
  end if;
  return jsonb_build_object('enabled',coalesce(p_enabled,previous),'eligible',eligible);
end $$;
revoke all on function public.manual_attendance_permission(uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.manual_attendance_permission(uuid,uuid,boolean) to authenticated;

create or replace function public.historical_attendance_request(p_site uuid, p_month date, p_action text, p_rows jsonb default '[]', p_overtime_reviewed boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); last_day date; row_data record; result jsonb := '[]';
  reason text; duplicate boolean; inserted integer := 0;
  manual boolean := p_action in ('manual_check','manual_save','manual_roster');
  today date := (now() at time zone 'Asia/Dhaka')::date;
  punch_minutes int; local_now timestamp := now() at time zone 'Asia/Dhaka';
  minute_now int := extract(hour from local_now)::int*60+extract(minute from local_now)::int;
  policy jsonb; amount_parts integer[];
  reviewed boolean := coalesce(p_overtime_reviewed,false);
begin
  if exists(select from public.sites where id=p_site and department<>'site_office') then
    raise exception 'Use the attendance workflow for this department.';
  end if;
  if manual then
    if not payroll_private.can_record_manual_attendance(actor,p_site) then
      raise exception 'Manual Attendance permission is required for this work location.' using errcode='42501'; end if;
    p_action := substr(p_action,8);
  else
    perform payroll_private.require_access(actor,p_site,'import');
  end if;
  if p_month is null or extract(day from p_month)<>1
    or p_month>date_trunc('month',today)::date then
    raise exception 'Select the current month or an earlier month.';
  end if;
  last_day := (p_month+interval '1 month - 1 day')::date;
  if not manual then last_day := least(last_day,today-1); end if;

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
    if not exists(select from public.sites s where s.id=p_site and s.status='active') then
      raise exception 'Choose an active work location for today’s attendance.';
    end if;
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
    elsif not manual and row_data.work_date>=today then
      reason := 'Import only completed dates before today in Bangladesh.';
    elsif row_data.work_date is null or row_data.work_date not between p_month and last_day or row_data.work_date>today then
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
      if manual then
        insert into public.audit_logs(actor_id,action,subject_id,details)
          values(actor,'site_office_manual_attendance_saved',row_data.worker,
            jsonb_build_object('site',p_site,'day',row_data.work_date,'source','manual','recordedAt',clock_timestamp()));
      end if;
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


create or replace function public.head_office_attendance(p_site uuid,p_day date,p_action text,p_rows jsonb default '[]')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  local_now timestamp := clock_timestamp() at time zone 'Asia/Dhaka';
  today date := local_now::date;
  current_minute int := extract(hour from local_now)::int*60+extract(minute from local_now)::int;
  schedule jsonb; row_input jsonb; employee uuid; entry_state text; entry_source text;
  reason text; check_in int; check_out int; break_mins int; worked int; regular int;
  additional int; overtime int; start_at int; end_at int; threshold int; office jsonb;
  previous payroll_private.historical_attendance%rowtype;
  current_entry payroll_private.historical_attendance%rowtype;
  changed int:=0;
begin
  if not exists(select from public.sites where id=p_site and department='head_office' and status='active')
    or not public.can_access_site(p_site) then
    raise exception 'Head Office access required.' using errcode='42501';
  end if;
  if p_day is null or p_day>today then raise exception 'Select today or an earlier date.'; end if;
  if p_action='roster' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'name',e.full_name,'code',e.employee_code,
      'teamId',case when e.site_id=p_site then e.team_id end,'attendance',
        case when h.id is not null then jsonb_build_object(
          'status',h.attendance_status,'remarks',h.remarks,'source',h.source,'updatedAt',h.office_work->>'updatedAt',
          'office',h.office_work,'regular',h.regular_minutes,'additional',h.additional_minutes,'overtime',h.overtime_minutes)
        end) order by e.full_name,e.id)
      from public.employees e
      left join payroll_private.historical_attendance h on h.site_id=p_site and h.employee_id=e.id and h.work_date=p_day
      where (e.site_id=p_site or exists(select from public.employee_transfers t where t.employee_id=e.id
        and p_site in (t.from_site_id,t.to_site_id)))
        and (e.joining_date is null or e.joining_date<=p_day)
        and (h.id is not null or p_day<today or e.status='active')
        and exists(select from payroll_private.day_sites(e.id,p_day,p_day) d where d.day_site=p_site and not d.collision)), '[]');
  end if;
  if not payroll_private.can_record_manual_attendance(actor,p_site) then
    raise exception 'Manual Attendance permission is required for this work location.' using errcode='42501';
  end if;
  if p_action is null or p_action not in ('save','delete') or jsonb_typeof(p_rows) is distinct from 'array'
    or jsonb_array_length(p_rows) not between 1 and 1000 then raise exception 'Select 1 to 1,000 entries.'; end if;
  if p_action='delete' and not public.is_site_admin() then
    raise exception 'An Admin or Developer must delete attendance.' using errcode='42501';
  end if;
  if (select count(distinct (x->>'employeeId')::uuid) from jsonb_array_elements(p_rows) x)<>jsonb_array_length(p_rows) then
    raise exception 'Each employee must appear once.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_site::text,7619));
  select v.policy->'office' into schedule from public.site_policy_versions v
    where v.site_id=p_site and v.effective_from<=p_day and v.policy?'office'
    order by v.effective_from desc,v.created_at desc,v.id limit 1;
  if schedule is null and p_action='save' then raise exception 'Set an office schedule for this date first.'; end if;
  start_at := (schedule->>'start')::int; end_at := (schedule->>'end')::int; threshold := (schedule->>'overtimeAfter')::int;
  for row_input in select x from jsonb_array_elements(p_rows) x order by (x->>'employeeId')::uuid loop
    employee := (row_input->>'employeeId')::uuid;
    perform payroll_private.lock_month(employee,date_trunc('month',p_day)::date);
    perform pg_advisory_xact_lock(hashtextextended(employee::text||p_day::text,7620));
    select * into previous from payroll_private.historical_attendance h where h.employee_id=employee and h.work_date=p_day;
    if previous.id is not null and (previous.site_id<>p_site or previous.office_work is null) then
      raise exception 'Attendance already exists for this employee and date.';
    end if;
    if (previous.office_work->>'updatedAt') is distinct from (row_input->>'expectedAt') then
      raise exception 'Attendance changed. Refresh before editing this date.';
    end if;
    if not exists(select from public.employees e cross join lateral payroll_private.day_sites(e.id,p_day,p_day) d
      where e.id=employee and d.day_site=p_site and not d.collision and (e.joining_date is null or e.joining_date<=p_day)
        and (previous.id is not null or p_day<today or e.status='active')) then
      raise exception 'An employee is unavailable at Head Office on that date.';
    end if;
    if payroll_private.history_live_conflict(employee,p_day) then
      raise exception 'Verified attendance or a correction already exists for this employee and date.';
    end if;
    if exists(select from payroll_private.liabilities l where l.employee_id=employee and l.month=date_trunc('month',p_day)::date
      and l.status not in ('draft','historical')) then raise exception 'Finalized payroll protects this date.'; end if;
    reason := trim(coalesce(row_input->>'remarks',''));
    if length(reason)>500 or ((previous.id is not null or p_action='delete' or p_day<today) and length(reason)<5) then
      raise exception 'Enter a reason of 5 to 500 characters for a historical entry or change.';
    end if;
    if p_action='delete' then
      if previous.id is null then raise exception 'There is no attendance to delete.'; end if;
      delete from payroll_private.historical_attendance where id=previous.id;
      current_entry := null;
    else
      entry_state := row_input->>'status';
      entry_source := case when row_input->>'source'='excel' then 'head_office_excel' else 'head_office' end;
      if previous.id is not null then entry_source := previous.source; end if;
      check_in := (row_input->>'checkIn')::int; check_out := (row_input->>'checkout')::int;
      break_mins := coalesce((row_input->>'breakMinutes')::int,(schedule->>'breakMinutes')::int);
      if entry_state is null or entry_state not in ('present','half_day','absent','leave') then raise exception 'Choose an attendance status.'; end if;
      if entry_state in ('present','half_day') then
        if check_in is null or check_in not between 0 and 1439
          or (check_out is null and (p_day<today or entry_state='half_day'))
          or (check_out is not null and check_out not between check_in+1 and 1439)
          or (p_day=today and greatest(check_in,check_out)>current_minute)
          or break_mins not between 0 and 1439
          or (check_out is not null and break_mins>=check_out-check_in) then
          raise exception 'Check office times and break. Work times must have already occurred.';
        end if;
      else
        check_in := null; check_out := null; break_mins := 0;
      end if;
      if entry_state='leave' and not exists(select from public.leave_requests l where l.employee_id=employee
        and l.site_id=p_site and l.status='approved' and p_day between l.start_date and l.end_date) then
        raise exception 'Approve the leave request before marking the employee on leave.';
      end if;
      worked := coalesce(check_out-check_in-break_mins,0);
      regular := case when check_out is null then 0 else greatest(0,least(check_out,end_at)-greatest(check_in,start_at)-break_mins) end;
      overtime := case when check_out>threshold then least(worked-regular,greatest(0,check_out-greatest(check_in,
        case when schedule->>'overtimeBasis'='end' then end_at else threshold end))) else 0 end;
      additional := worked-regular-overtime;
      office := jsonb_build_object('checkIn',check_in,'checkout',check_out,'breakMinutes',break_mins,
        'lateMinutes',case when check_in is null then 0 else greatest(0,check_in-start_at-(schedule->>'graceMinutes')::int) end,
        'earlyMinutes',case when check_out is null then 0 else greatest(0,end_at-check_out) end,
        'updatedAt',clock_timestamp());
      insert into payroll_private.historical_attendance(site_id,employee_id,work_date,regular_minutes,additional_minutes,
        overtime_minutes,attendance_status,reviewed_by,source,remarks,office_work)
      values(p_site,employee,p_day,regular,additional,overtime,entry_state,actor,entry_source,reason,office)
      on conflict (employee_id,work_date) do update set regular_minutes=excluded.regular_minutes,
        additional_minutes=excluded.additional_minutes,overtime_minutes=excluded.overtime_minutes,
        attendance_status=excluded.attendance_status,reviewed_by=excluded.reviewed_by,remarks=excluded.remarks,office_work=excluded.office_work
      returning * into current_entry;
    end if;
    if previous.id is not null and (p_action='delete' or previous.overtime_minutes<>current_entry.overtime_minutes) then
      with removed as (
        delete from public.overtime_approvals where employee_id=employee and site_id=p_site and work_date=p_day returning *
      )
      insert into public.audit_logs(actor_id,action,subject_id,details)
        select actor,'head_office_overtime_invalidated',employee,to_jsonb(removed) from removed;
    end if;
    insert into public.audit_logs(actor_id,action,subject_id,details)
      values(actor,'head_office_attendance_'||p_action,employee,
        jsonb_build_object('site',p_site,'day',p_day,'reason',reason,'previous',to_jsonb(previous),'entry',to_jsonb(current_entry)));
    changed := changed+1;
  end loop;
  return jsonb_build_object('changed',changed);
end $$;

create or replace function public.manual_salary_inputs(p_actor uuid,p_site uuid,p_worker uuid,p_date date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not payroll_private.can_record_manual_attendance(p_actor,p_site) then
    raise exception 'Manual Attendance permission is required for this work location.' using errcode='42501';
  end if;
  return payroll_private.calculation_inputs(p_actor,p_site,p_worker,date_trunc('month',p_date)::date,'view');
end $$;

commit;

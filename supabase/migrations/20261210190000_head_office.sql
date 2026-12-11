-- Reuse the sites foreign key as a department work location. Only Site Office
-- rows may enter the existing GPS/photo flow.
alter table public.sites add column department text not null default 'site_office'
  check (department in ('head_office','site_office','factory'));
alter table public.sites add constraint office_has_no_coordinates
  check (department='site_office' or (latitude is null and longitude is null and polygon='[]'::jsonb));
create unique index one_head_office on public.sites(department) where department='head_office';
insert into public.sites(code,name,department,working_days,policy)
values ('SIMEX-HQ','Head Office','head_office','{}','{"officeLocation":true}');

-- Legacy Admin approval assigned all modules automatically. Preserve their
-- Site Office access and require an explicit decision for the new department.
update public.account_access a set modules=array['site_office'],updated_at=now()
where exists(select 1 from public.user_roles r where r.user_id=a.user_id and r.role='admin');

create function public.has_department(p_actor uuid,p_department text) returns boolean
language sql stable security definer set search_path='' as $$
  select p_department in ('head_office','site_office','factory')
    and (public.has_role(p_actor,'developer') or exists(
      select 1 from public.account_access a where a.user_id=p_actor and a.status='active'
        and p_department=any(a.modules)
        and (public.has_role(p_actor,'admin') or public.has_role(p_actor,'manager'))
    ));
$$;
revoke all on function public.has_department(uuid,text) from public,anon,authenticated,service_role;

create function public.has_work_location(p_actor uuid,p_site uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from public.sites s where s.id=p_site and public.has_department(p_actor,s.department)
    and (s.department='head_office' or public.has_role(p_actor,'developer') or
      public.has_role(p_actor,'admin') or exists(
        select from public.account_access a where a.user_id=p_actor and s.id=any(a.site_ids))));
$$;
revoke all on function public.has_work_location(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.can_access_site(_site uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select public.has_work_location(auth.uid(),_site);
$$;
create function public.can_manage_construction_sites() returns boolean
language sql stable security definer set search_path='' as $$
  select public.is_site_admin() and public.has_department(auth.uid(),'site_office');
$$;
revoke all on function public.can_manage_construction_sites() from public,anon,service_role;
grant execute on function public.can_manage_construction_sites() to authenticated;

create function public.can_read_site_calendar() returns boolean
language sql stable security definer set search_path='' as $$
  select public.has_department(auth.uid(),'site_office');
$$;
revoke all on function public.can_read_site_calendar() from public,anon,service_role;
grant execute on function public.can_read_site_calendar() to authenticated;
alter policy holidays_read on public.holidays using (
  case when site_id is null then public.can_read_site_calendar() else public.can_access_site(site_id) end);

create or replace function public.staff_directory()
returns table(user_id uuid,full_name text,role public.app_role,site_ids uuid[])
language sql stable security definer set search_path='' as $$
  select p.id,coalesce(nullif(p.full_name,''),'Unnamed user'),r.role,
    case when public.is_site_admin() then a.site_ids else '{}'::uuid[] end
  from public.profiles p join public.account_access a on a.user_id=p.id and a.status='active'
    join public.user_roles r on r.user_id=p.id
  where public.is_staff() and (
    public.has_role(auth.uid(),'developer') or r.role='developer' or exists(
      select from unnest(a.modules) d where public.has_department(auth.uid(),d)));
$$;


alter policy sites_insert on public.sites with check (department='site_office' and public.can_manage_construction_sites());
alter policy sites_update on public.sites
  using (department='site_office' and public.can_manage_construction_sites())
  with check (department='site_office' and public.can_manage_construction_sites());
alter policy leave_review on public.leave_requests using (public.is_site_admin() and public.can_access_site(site_id))
  with check (public.is_site_admin() and public.can_access_site(site_id));
alter policy holidays_insert on public.holidays with check (public.is_site_admin()
  and case when site_id is null then public.can_manage_construction_sites() else public.can_access_site(site_id) end);
alter policy holidays_delete on public.holidays using (public.is_site_admin()
  and case when site_id is null then public.can_manage_construction_sites() else public.can_access_site(site_id) end);
alter policy overtime_insert on public.overtime_approvals with check
  (public.is_site_admin() and public.can_access_site(site_id) and decided_by=auth.uid());
alter policy overtime_update on public.overtime_approvals using (public.is_site_admin() and public.can_access_site(site_id))
  with check (public.is_site_admin() and public.can_access_site(site_id) and decided_by=auth.uid());
alter policy corrections_insert on public.attendance_corrections with check (
  public.can_access_site(site_id) and requested_by=auth.uid() and status='pending'
    and exists(select from public.sites s where s.id=site_id and s.department='site_office'));
alter policy corrections_review on public.attendance_corrections using (
  public.is_site_admin() and public.can_access_site(site_id) and requested_by<>auth.uid() and status='pending'
    and exists(select from public.sites s where s.id=site_id and s.department='site_office'))
  with check (public.is_site_admin() and public.can_access_site(site_id) and requested_by<>auth.uid());

create or replace function public.photo_site_allowed(_name text) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare sid uuid;
begin
  begin sid:=split_part(_name,'/',1)::uuid; exception when invalid_text_representation then return false; end;
  return exists(select from public.sites s where s.id=sid and s.department='site_office' and public.can_access_site(sid));
end $$;

create or replace function payroll_private.can(actor uuid,site uuid,cap payroll_private.capability)
returns boolean language sql stable set search_path='' as $$
  select coalesce(public.has_work_location(actor,site) and (
    public.has_role(actor,'developer') or (
      exists(select from payroll_private.grants g where g.user_id=actor and g.site_id=site and g.capability='view')
      and exists(select from payroll_private.grants g where g.user_id=actor and g.site_id=site and g.capability=cap)
    )
  ),false);
$$;

alter table payroll_private.historical_attendance drop constraint historical_attendance_source_check;
alter table payroll_private.historical_attendance add constraint historical_attendance_source_check
  check (source in ('excel','manual','head_office','head_office_excel'));
alter table payroll_private.historical_attendance add column office_work jsonb
  check (office_work is null or jsonb_typeof(office_work)='object');
do $$
declare old_check text;
begin
  select conname into strict old_check from pg_constraint
  where conrelid='payroll_private.historical_attendance'::regclass and contype='c'
    and pg_get_constraintdef(oid) like '%regular_minutes + additional_minutes%attendance_status%';
  execute format('alter table payroll_private.historical_attendance drop constraint %I', old_check);
end $$;
alter table payroll_private.historical_attendance add constraint reviewed_duration_status check (
  (regular_minutes+additional_minutes+overtime_minutes>0)=(attendance_status in ('present','half_day'))
  or (office_work is not null and attendance_status='present' and office_work->>'checkout' is null));

create function public.save_head_office_schedule(p_site uuid,p_effective date,p_schedule jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare start_at int; end_at int; breaks int; grace int; overtime_after int; weekdays int[];
  today date := (now() at time zone 'Asia/Dhaka')::date;
begin
  if not exists(select from public.sites where id=p_site and department='head_office')
    or not public.can_access_site(p_site) or not public.is_site_admin() then
    raise exception 'Head Office settings access required.' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_site::text,7619));
  start_at := (p_schedule->>'start')::int; end_at := (p_schedule->>'end')::int;
  breaks := (p_schedule->>'breakMinutes')::int; grace := (p_schedule->>'graceMinutes')::int;
  overtime_after := (p_schedule->>'overtimeAfter')::int;
  select array_agg(x::int order by x::int) into weekdays from jsonb_array_elements_text(p_schedule->'days') d(x);
  if p_effective is null or start_at is null or end_at is null or breaks is null or grace is null
    or start_at not between 0 and 1438 or end_at not between start_at+1 and 1439
    or breaks not between 0 and end_at-start_at-1 or grace not between 0 and end_at-start_at
    or (overtime_after is not null and overtime_after not between end_at and 1439)
    or p_schedule->>'overtimeBasis' is null or p_schedule->>'overtimeBasis' not in ('threshold','end')
    or weekdays is null or cardinality(weekdays) not between 1 and 7
    or exists(select from unnest(weekdays) d where d not between 0 and 6)
    or cardinality(weekdays)<>(select count(distinct d) from unnest(weekdays) d) then
    raise exception 'Enter valid office hours, break, working days and overtime rules.';
  end if;
  if exists(select from public.site_policy_versions v where v.site_id=p_site and v.policy?'office' and v.effective_from=p_effective)
    or exists(select from payroll_private.historical_attendance h where h.site_id=p_site and h.work_date>=p_effective) then
    raise exception 'Choose an unused effective date after affected attendance.';
  end if;
  insert into public.site_policy_versions(site_id,policy,working_days,effective_from,created_by)
    values(p_site,jsonb_build_object('office',p_schedule),weekdays,p_effective,auth.uid());
  insert into public.audit_logs(actor_id,action,subject_id,details)
    values(auth.uid(),'head_office_schedule_saved',p_site,jsonb_build_object('effectiveFrom',p_effective,'schedule',p_schedule,'savedOn',today));
end $$;
revoke all on function public.save_head_office_schedule(uuid,date,jsonb) from public,anon,service_role;
grant execute on function public.save_head_office_schedule(uuid,date,jsonb) to authenticated;

create function public.head_office_attendance(p_site uuid,p_day date,p_action text,p_rows jsonb default '[]')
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
revoke all on function public.head_office_attendance(uuid,date,text,jsonb) from public,anon,service_role;
grant execute on function public.head_office_attendance(uuid,date,text,jsonb) to authenticated;

create or replace function public.manage_account(_user_id uuid,_status public.account_status,_role public.app_role,_modules text[],_site_ids uuid[] DEFAULT '{}',_permissions jsonb DEFAULT '{}') RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF NOT public.has_role(auth.uid(),'developer') THEN RAISE EXCEPTION 'Developer access required'; END IF;
 IF _user_id=auth.uid() OR EXISTS(SELECT 1 FROM public.system_bootstrap WHERE claimed_user_id=_user_id) THEN RAISE EXCEPTION 'Initial Developer account cannot be changed here'; END IF;
 IF NOT _modules<@ARRAY['head_office','site_office','factory']::text[] OR jsonb_typeof(_permissions)<>'object' THEN RAISE EXCEPTION 'Invalid access settings'; END IF;
 IF _status NOT IN ('active','rejected','suspended','deactivated') THEN RAISE EXCEPTION 'Invalid account decision'; END IF;
 IF _status='active' AND NOT EXISTS(SELECT 1 FROM auth.users WHERE id=_user_id AND email_confirmed_at IS NOT NULL) THEN RAISE EXCEPTION 'Email verification required before approval'; END IF;
 UPDATE public.account_access SET status=_status,modules=CASE WHEN _role = 'developer' THEN ARRAY['head_office','site_office','factory'] ELSE _modules END,site_ids=_site_ids,permissions=CASE WHEN _permissions='{}'::jsonb THEN permissions ELSE _permissions END,approved_at=CASE WHEN _status='active' THEN now() ELSE approved_at END,approved_by=auth.uid(),updated_at=now() WHERE user_id=_user_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Account not found'; END IF;
 DELETE FROM public.user_roles WHERE user_id=_user_id; INSERT INTO public.user_roles(user_id,role) VALUES(_user_id,_role);
 INSERT INTO public.audit_logs(actor_id,action,subject_id,details) VALUES(auth.uid(),'account_'||_status::text,_user_id,jsonb_build_object('role',_role,'modules',_modules,'sites',_site_ids,'permissions',_permissions));
END $$;

create or replace function public.delete_site(_site_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _site public.sites%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_site_admin() OR NOT EXISTS (
    SELECT 1 FROM public.account_access WHERE user_id = auth.uid() AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  SELECT * INTO _site FROM public.sites WHERE id = _site_id AND department='site_office' AND public.can_access_site(id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Site not found'; END IF;
  IF EXISTS (SELECT 1 FROM public.employees WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.teams WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.attendance_batches WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.attendance_records WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.attendance_photos WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.attendance_corrections WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.overtime_approvals WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.leave_requests WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.holidays WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.employee_transfers WHERE from_site_id = _site_id OR to_site_id = _site_id)
  THEN
    RAISE EXCEPTION 'This site has workers, teams or history and cannot be deleted. Archive it from Edit instead.';
  END IF;
  DELETE FROM public.site_policy_versions WHERE site_id = _site_id;
  UPDATE public.account_access SET site_ids = array_remove(site_ids, _site_id), updated_at = now()
    WHERE _site_id = ANY(site_ids);
  DELETE FROM public.sites WHERE id = _site_id;
  INSERT INTO public.audit_logs(actor_id, action, subject_id, details)
    VALUES(auth.uid(), 'site_deleted', _site_id, jsonb_build_object('code', _site.code, 'name', _site.name, 'schedule', _site.policy, 'working_days', _site.working_days));
END;
$$;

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
  if exists(select from public.sites where id=p_site and department<>'site_office') then
    raise exception 'Use the attendance workflow for this department.';
  end if;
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
      h.overtime_minutes as "overtimeMinutes",h.attendance_status as status
    from payroll_private.historical_attendance h
    where h.site_id=p_site and h.work_date between p_from and p_to and (p_worker is null or h.employee_id=p_worker)
      and (p_after_date is null or (h.work_date,h.employee_id)>(p_after_date,p_after_worker))
      and not payroll_private.history_live_conflict(h.employee_id,h.work_date)
    order by h.work_date,h.employee_id limit 1000
  ) x),'[]');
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
      'workingDays',case when s.department='head_office' and not coalesce(sp.policy?'office',false) then '{}'::int[]
          else coalesce(sp.working_days,s.working_days) end,'attendancePolicyId',sp.id,
      'events', coalesce((select jsonb_object_agg(v.event,v.event_time order by v.event) from events v where v.work_date=d.day and v.site_id=d.day_site),'{}'),
      'evidence', coalesce((select jsonb_agg(jsonb_build_array(v.event,v.id,v.priority) order by v.event) from events v where v.work_date=d.day and v.site_id=d.day_site),'[]'),
      'holidays',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'kind',h.kind) order by h.id)
        from public.holidays h where h.day=d.day and (h.site_id=d.day_site or (h.site_id is null and s.department='site_office'))),'[]'),
      'leave',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'type',l.leave_type,'halfDay',l.half_day) order by l.id)
        from public.leave_requests l where l.site_id=d.day_site and l.employee_id=worker and
          l.status='approved' and d.day between l.start_date and l.end_date),'[]'),
      'overtime', (select jsonb_build_object('id',o.id,'status',o.status,'minutes',o.minutes)
        from public.overtime_approvals o where o.site_id=d.day_site and o.employee_id=worker and o.work_date=d.day),
      'pending', (hi.office_work is not null and hi.attendance_status='present' and hi.office_work->>'checkout' is null) or
        (s.department='head_office' and not coalesce(sp.policy?'office',false)) or exists(select from public.attendance_records r join public.attendance_batches b on b.id=r.batch_id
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
        case when hi.punches is not null or hi.source in ('manual','head_office','head_office_excel')
          then jsonb_build_object('source',hi.source,'punches',hi.punches) ||
               case when hi.office_work is not null then jsonb_build_object('office',hi.office_work) else '{}'::jsonb end else '{}'::jsonb end)
      end as item
    from days d join public.sites s on s.id=d.day_site
    left join payroll_private.historical_attendance hi on hi.employee_id=worker and hi.work_date=d.day
    left join lateral (
      select p.id,p.policy,p.working_days from public.site_policy_versions p where p.site_id=d.day_site
      and (s.department='site_office' or (p.policy?'office' and p.effective_from<=d.day))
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

create or replace function public.set_site_managers(_site_id uuid,_user_ids uuid[])
returns void language plpgsql security definer set search_path='' as $$
begin
  if not public.can_manage_construction_sites() or not public.can_access_site(_site_id)
    or not exists(select from public.sites where id=_site_id and department='site_office') then
    raise exception 'Site Office admin access required.' using errcode='42501';
  end if;
  update public.account_access a set site_ids=case when a.user_id=any(_user_ids)
    then array(select distinct x from unnest(a.site_ids||_site_id) x)
    else array_remove(a.site_ids,_site_id) end,updated_at=now()
  where exists(select from public.user_roles r where r.user_id=a.user_id and r.role='manager')
    and (a.user_id=any(_user_ids) or _site_id=any(a.site_ids));
  insert into public.audit_logs(actor_id,action,subject_id,details)
    values(auth.uid(),'site_managers_set',_site_id,jsonb_build_object('managers',_user_ids));
end $$;

create function public.guard_head_office_overtime() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if (new.site_id,new.employee_id,new.work_date) is distinct from (old.site_id,old.employee_id,old.work_date) then
      raise exception 'The employee, location and date of an overtime decision cannot change.';
    end if;
  end if;
  if exists(select from public.sites where id=new.site_id and department='head_office') then
    perform payroll_private.lock_month(new.employee_id,date_trunc('month',new.work_date)::date);
    if exists(select from payroll_private.liabilities l where l.employee_id=new.employee_id
      and l.month=date_trunc('month',new.work_date)::date and l.status not in ('draft','historical')) then
      raise exception 'Finalized payroll protects this overtime decision.';
    end if;
    if not exists(select from payroll_private.historical_attendance h where h.employee_id=new.employee_id
      and h.site_id=new.site_id and h.work_date=new.work_date and h.overtime_minutes>0 and new.minutes<=h.overtime_minutes) then
      raise exception 'Overtime must match recorded Head Office hours.';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.guard_head_office_overtime() from public,anon,authenticated,service_role;
create trigger head_office_overtime_checks before insert or update on public.overtime_approvals
  for each row execute function public.guard_head_office_overtime();

create function public.head_office_report(p_site uuid,p_from date,p_to date,p_after date default null,p_worker uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not public.can_access_site(p_site) or not exists(select from public.sites where id=p_site and department='head_office') then
    raise exception 'Head Office access required.' using errcode='42501';
  end if;
  if p_from is null or p_to is null or p_to-p_from not between 0 and 30 then
    raise exception 'Choose a report range of up to 31 days.';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(r) order by r.date,r.id) from (
    select e.id,e.employee_code as code,e.full_name as name,h.work_date as date,
      h.attendance_status as status,h.remarks,h.source,h.office_work as office,
      h.regular_minutes as regular,h.additional_minutes as additional,h.overtime_minutes as overtime
    from payroll_private.historical_attendance h join public.employees e on e.id=h.employee_id
    where h.site_id=p_site and h.work_date between p_from and p_to
      and (p_after is null or (h.work_date,h.employee_id)>(p_after,p_worker))
      and not payroll_private.history_live_conflict(h.employee_id,h.work_date)
    order by h.work_date,h.employee_id limit 1000
  ) r),'[]');
end $$;
revoke all on function public.head_office_report(uuid,date,date,date,uuid) from public,anon,service_role;
grant execute on function public.head_office_report(uuid,date,date,date,uuid) to authenticated;

create or replace function payroll_private.day_sites(worker uuid, first_day date, last_day date)
returns table(day date, day_site uuid, collision boolean)
language sql stable set search_path = '' as $$
  with evidence as (
    select r.work_date,r.site_id from public.attendance_records r
      join public.attendance_batches b on b.id=r.batch_id
      where r.employee_id=worker and r.work_date between first_day and last_day and r.status='confirmed'
        and (b.gps_verified or b.exception_status='approved')
        and not exists (select 1 from public.attendance_corrections c where c.employee_id=worker
          and c.site_id=r.site_id and c.work_date=r.work_date and c.event=r.event and c.status='approved')
    union all
    select x.work_date,x.site_id from (
      select distinct on(c.site_id,c.work_date,c.event) c.site_id,c.work_date,c.remove
      from public.attendance_corrections c where c.employee_id=worker and c.status='approved'
        and c.work_date between first_day and last_day
      order by c.site_id,c.work_date,c.event,c.reviewed_at desc nulls last,c.id
    ) x where not x.remove
    union all
    select h.work_date,h.site_id from payroll_private.historical_attendance h
      where h.employee_id=worker and h.work_date between first_day and last_day
        and h.office_work is not null
  ), work as (
    select work_date,array_agg(distinct site_id order by site_id) as sites from evidence group by work_date
  )
  select d::date,coalesce(w.sites[1],(
    select t.from_site_id from public.employee_transfers t where t.employee_id=worker
      and t.from_site_id is distinct from t.to_site_id and (t.moved_at at time zone 'Asia/Dhaka')::date>d::date
    order by t.moved_at,t.id limit 1
  ),e.site_id),coalesce(cardinality(w.sites)>1,false)
  from public.employees e cross join generate_series(first_day::timestamp,last_day::timestamp,interval '1 day') d
  left join work w on w.work_date=d::date where e.id=worker
$$;

-- Keep the existing live submission and verification flow. Reject only a
-- collision with an already recorded office day for the same employee.
create function public.guard_department_attendance_overlap() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.employee_id::text||new.work_date::text,7620));
  if exists(select from payroll_private.historical_attendance h
    where h.employee_id=new.employee_id and h.work_date=new.work_date and h.office_work is not null) then
    raise exception 'Head Office attendance already exists for this employee and date.';
  end if;
  return new;
end $$;
revoke all on function public.guard_department_attendance_overlap() from public,anon,authenticated,service_role;
create trigger department_attendance_overlap before insert on public.attendance_records
  for each row execute function public.guard_department_attendance_overlap();

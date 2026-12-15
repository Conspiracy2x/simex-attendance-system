begin;

create table payroll_private.employee_work_policies (
  site_id uuid not null references public.sites(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  effective_from date not null,
  policy jsonb not null check (jsonb_typeof(policy)='object'),
  primary key (site_id,employee_id,effective_from)
);
alter table payroll_private.employee_work_policies enable row level security;
revoke all on table payroll_private.employee_work_policies from public,anon,authenticated,service_role;

create function payroll_private.employee_work_policy(p_site uuid,p_worker uuid,p_day date)
returns jsonb language sql stable set search_path='' as $$
  select p.policy from payroll_private.employee_work_policies p
  where p.site_id=p_site and p.employee_id=p_worker and p.effective_from<=p_day
  order by p.effective_from desc limit 1
$$;

create function payroll_private.apply_employee_shift_policy(base jsonb,work jsonb,shift text)
returns jsonb language sql immutable set search_path='' as $$
  select case
    when work->>'method' is distinct from 'fixed' or not (work ? shift) then base
    when shift='night' then base||jsonb_build_object(
      'nightShift',(work->'night')-'paid','nightBreakPaid',work->'night'->'paid','workedBreakOvertime',false)
    when shift='day' then base||jsonb_build_object(
      'morningOpen',work->'day'->'start','morningStart',work->'day'->'start',
      'morningEnd',work->'day'->'breakStart','afternoonOpen',work->'day'->'breakEnd',
      'afternoonStart',work->'day'->'breakEnd','regularEnd',work->'day'->'end',
      'overtimeThreshold',work->'day'->'end','overtimeMethod','after_threshold',
      'dayBreakPaid',work->'day'->'paid','workedBreakOvertime',false)
    else base end
$$;

create function public.site_employee_work_policies(p_site uuid,p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not public.can_access_site(p_site) then
    raise exception 'Site access is required.' using errcode='42501';
  end if;
  if p_from is null or p_to is null or p_from>p_to or p_to-p_from>366 then
    raise exception 'Select an attendance range within one year.';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('employeeId',p.employee_id,
    'effectiveFrom',p.effective_from,'policy',p.policy) order by p.employee_id,p.effective_from desc)
    from payroll_private.employee_work_policies p
    where p.site_id=p_site and p.effective_from<=p_to
    and (p.effective_from>=p_from or p.effective_from=(
      select max(prev.effective_from) from payroll_private.employee_work_policies prev
      where prev.site_id=p_site and prev.employee_id=p.employee_id and prev.effective_from<p_from))
    ),'[]');
end $$;

create function public.save_employee_work_policy(p_site uuid,p_employees uuid[],p_effective date,p_policy jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare worker uuid; shift text; fixed_spec jsonb; clocks text[]; valid_count int; previous jsonb;
begin
  if auth.uid() is null or not public.is_site_admin() or not public.can_access_site(p_site)
    or not exists(select from public.sites s where s.id=p_site and s.department='site_office') then
    raise exception 'Site Office administrator access is required.' using errcode='42501';
  end if;
  if p_effective is null or coalesce(cardinality(p_employees),0) not between 1 and 200
    or jsonb_typeof(p_policy) is distinct from 'object'
    or coalesce(p_policy->>'method','') not in ('standard','fixed','recorded')
    or coalesce(p_policy->>'overtime','') not in ('automatic','manual')
    or exists(select from jsonb_object_keys(p_policy) k where k not in ('method','overtime','day','night')) then
    raise exception 'Choose 1–200 employees, an effective date, and supported policy options.';
  end if;
  if p_policy->>'method'='fixed' and not (p_policy ?| array['day','night']) then
    raise exception 'Configure at least one fixed shift.';
  end if;
  foreach shift in array array['day','night'] loop
    if not (p_policy ? shift) then continue; end if;
    fixed_spec := p_policy->shift;
    if p_policy->>'method'<>'fixed' or jsonb_typeof(fixed_spec) is distinct from 'object'
      or jsonb_typeof(fixed_spec->'paid') is distinct from 'boolean'
      or exists(select from unnest(array['start','breakStart','breakEnd','end']) key
        where coalesce(fixed_spec->>key,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then
      raise exception 'Configure valid start, break and end times for the fixed shift.';
    end if;
    clocks := array[fixed_spec->>'start',fixed_spec->>'breakStart',fixed_spec->>'breakEnd',fixed_spec->>'end'];
    if (shift='night' and payroll_private.night_shift_schedule(jsonb_build_object('nightShift',fixed_spec-'paid')) is null)
      or (shift='day' and not (clocks[1]<clocks[2] and clocks[2]<clocks[3] and clocks[3]<clocks[4])) then
      raise exception 'The fixed shift times are out of order.';
    end if;
  end loop;
  select count(*) into valid_count from public.employees e
  where e.id=any(p_employees) and e.site_id=p_site and e.status<>'archived';
  if valid_count<>cardinality(p_employees) then
    raise exception 'Choose distinct employees assigned to this site.';
  end if;
  for worker in select unnest(p_employees) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended(worker::text,12904));
    if exists(select from payroll_private.liabilities l where l.employee_id=worker
      and l.status not in ('draft','historical') and (l.month+interval '1 month')::date>p_effective
      and l.month < coalesce((select min(p.effective_from) from payroll_private.employee_work_policies p
        where p.employee_id=worker and p.site_id=p_site and p.effective_from>p_effective),'infinity'::date)) then
      raise exception 'The selected date would change a finalized payroll period. Choose a later date.';
    end if;
    select p.policy into previous from payroll_private.employee_work_policies p
      where p.site_id=p_site and p.employee_id=worker and p.effective_from=p_effective;
    insert into payroll_private.employee_work_policies(site_id,employee_id,effective_from,policy)
      values(p_site,worker,p_effective,p_policy)
      on conflict(site_id,employee_id,effective_from) do update set policy=excluded.policy;
    insert into public.audit_logs(actor_id,action,subject_id,details)
      values(auth.uid(),'employee_work_policy_saved',worker,
        jsonb_build_object('site',p_site,'effectiveFrom',p_effective,'previous',previous,'policy',p_policy));
  end loop;
  return valid_count;
end $$;

revoke all on function payroll_private.employee_work_policy(uuid,uuid,date),
  payroll_private.apply_employee_shift_policy(jsonb,jsonb,text) from public,anon,authenticated,service_role;
revoke all on function public.site_employee_work_policies(uuid,date,date),
  public.save_employee_work_policy(uuid,uuid[],date,jsonb) from public,anon,service_role;
grant execute on function public.site_employee_work_policies(uuid,date,date),
  public.save_employee_work_policy(uuid,uuid[],date,jsonb) to authenticated;

alter table public.overtime_approvals add column reason text
  check (reason is null or length(btrim(reason)) between 5 and 500);

create function payroll_private.validate_manual_site_overtime() returns trigger
language plpgsql security definer set search_path='' as $$
declare work jsonb; hours payroll_private.historical_attendance%rowtype; punches jsonb; bits jsonb;
  policy jsonb; shift text; parts int[]; ceiling int; midnight double precision;
begin
  work := payroll_private.employee_work_policy(new.site_id,new.employee_id,new.work_date);
  if work->>'overtime' is distinct from 'manual' then return new; end if;
  if auth.uid() is null or not public.is_site_admin() or not public.can_access_site(new.site_id)
    or new.decided_by is distinct from auth.uid() then
    raise exception 'Site Office administrator access is required.' using errcode='42501';
  end if;
  if new.reason is null or length(btrim(new.reason)) not between 5 and 500 then
    raise exception 'Enter the reason for the overtime decision.';
  end if;
  if new.status='rejected' then return new; end if;
  if new.minutes<=0 or new.work_date>(now() at time zone 'Asia/Dhaka')::date then
    raise exception 'Enter approved minutes for completed attendance.';
  end if;
  select * into hours from payroll_private.historical_attendance h where h.site_id=new.site_id
    and h.employee_id=new.employee_id and h.work_date=new.work_date;
  if found then
    ceiling := hours.overtime_minutes;
  else
    select r.value into bits from jsonb_array_elements(public.attendance_days(
      new.work_date,new.work_date,new.site_id,new.employee_id)) r(value) limit 1;
    if bits is null or (bits->>5 is null and bits->>3 is null) then
      raise exception 'Save or complete attendance before approving overtime.';
    end if;
    shift := case bits->>8 when 'night' then 'night' else 'day' end;
    midnight := extract(epoch from (new.work_date::timestamp at time zone 'Asia/Dhaka'));
    punches := jsonb_build_object('mi',((bits->>2)::double precision-midnight)::int/60,
      'mo',((bits->>3)::double precision-midnight)::int/60,
      'ai',((bits->>4)::double precision-midnight)::int/60,
      'fo',((bits->>5)::double precision-midnight)::int/60);
    -- The helper accepts clocks within one calendar day and normalizes Night Shift itself.
    select jsonb_object_agg(k,case when v='null'::jsonb then v else to_jsonb(v::int%1440) end)
      into punches from jsonb_each(punches) p(k,v);
    select coalesce((select v.policy from public.site_policy_versions v where v.site_id=s.id
      and v.effective_from<=new.work_date order by v.effective_from desc,v.created_at desc,v.id limit 1),s.policy)
      into policy from public.sites s where s.id=new.site_id;
    parts := payroll_private.site_shift_work_minutes(punches,
      payroll_private.apply_employee_shift_policy(policy,work,shift),shift,null);
    ceiling := case when work->>'method'='recorded' then parts[1]+parts[2]+parts[3] else parts[3] end;
  end if;
  if ceiling is null or new.minutes>ceiling then
    raise exception 'Approved overtime exceeds the recorded eligible minutes.';
  end if;
  return new;
end $$;
revoke all on function payroll_private.validate_manual_site_overtime() from public,anon,authenticated,service_role;
create trigger overtime_guard_special_employee before insert or update on public.overtime_approvals
  for each row execute function payroll_private.validate_manual_site_overtime();

create function public.decide_site_employee_overtime(p_site uuid,p_worker uuid,p_day date,p_minutes int,p_status text,p_reason text)
returns void language plpgsql security invoker set search_path='' as $$
begin
  insert into public.overtime_approvals(site_id,employee_id,work_date,minutes,status,reason,decided_by)
    values(p_site,p_worker,p_day,p_minutes,p_status,btrim(p_reason),auth.uid())
    on conflict(employee_id,work_date) do update set minutes=excluded.minutes,status=excluded.status,
      reason=excluded.reason,decided_by=excluded.decided_by,decided_at=now()
    where public.overtime_approvals.site_id=excluded.site_id;
  if not found then raise exception 'This decision belongs to a different site.'; end if;
end $$;
revoke all on function public.decide_site_employee_overtime(uuid,uuid,date,int,text,text) from public,anon,service_role;
grant execute on function public.decide_site_employee_overtime(uuid,uuid,date,int,text,text) to authenticated;

do $upgrade$
declare original text; revised text; opening_at int; check_at int;
begin
  original := pg_get_functiondef('public.historical_attendance_request(uuid,date,text,jsonb,boolean)'::regprocedure);
  revised := replace(original, '  explicit_shift boolean;', '  work jsonb; supplied_special boolean; recorded_method boolean; explicit_shift boolean;');
  if revised=original then raise exception 'Unexpected attendance variable declarations.'; end if;
  original := revised;
  revised := replace(original, '    explicit_shift := row_data.shift_type is not null;',
    $$    explicit_shift := row_data.shift_type is not null;
    work := payroll_private.employee_work_policy(p_site,row_data.worker,row_data.work_date);
    recorded_method := coalesce(work->>'method'='recorded',false);
    supplied_special := coalesce(work->>'method' in ('fixed','recorded'),false)
      and (manual or row_data.import_mode is not distinct from 'use_hours')
      and (row_data.regular is not null or row_data.additional is not null or row_data.overtime is not null);$$);
  if revised=original then raise exception 'Unexpected attendance row setup.'; end if;
  original := revised;
  revised := replace(original, $$      where s.id=p_site;
      if explicit_shift then$$,
    $$      where s.id=p_site;
      policy := payroll_private.apply_employee_shift_policy(policy,work,coalesce(row_data.shift_type,'day'));
      if recorded_method then policy := jsonb_set(policy,'{maxDailyMinutes}','1440'); end if;
      if explicit_shift then$$);
  if revised=original then raise exception 'Unexpected attendance policy lookup.'; end if;
  original := revised;
  revised := replace(original, $$    if row_data.punches is not null then
      if manual and not explicit_shift then$$,
    $$    if recorded_method then regular_limit := 1440; end if;
    if row_data.punches is not null then
      if manual and not explicit_shift and not recorded_method then$$);
  if revised=original then raise exception 'Unexpected attendance punch classification.'; end if;
  original := revised;
  revised := replace(original,
    $$        elsif row_data.exception_reason='' and
          ((row_data.total_minutes$$,
    $$        elsif supplied_special and row_data.exception_reason=''
          and coalesce(row_data.regular,0)::bigint+coalesce(row_data.additional,0)+coalesce(row_data.overtime,0)
            >workbook_parts[1]+workbook_parts[2]+workbook_parts[3] then
          workbook_issue := 'The recorded payable hours exceed the attendance span.';
        elsif not supplied_special and row_data.exception_reason='' and
          ((row_data.total_minutes$$);
  if revised=original then raise exception 'Unexpected attendance total checks.'; end if;
  original := revised;
  revised := replace(original, $$        elsif row_data.import_mode is not null and row_data.exception_reason='' and$$,
    $$        elsif not supplied_special and row_data.import_mode is not null and row_data.exception_reason='' and$$);
  if revised=original then raise exception 'Unexpected workbook breakdown checks.'; end if;
  original := revised;
  revised := replace(original, $$        elsif row_data.exception_reason='' and row_data.overtime>workbook_parts[3] then$$,
    $$        elsif not recorded_method and row_data.exception_reason='' and row_data.overtime>workbook_parts[3] then$$);
  if revised=original then raise exception 'Unexpected workbook overtime checks.'; end if;
  original := revised;
  revised := replace(original, $$            row_data.regular := workbook_parts[1];
            row_data.additional := workbook_parts[2];
            row_data.overtime := workbook_parts[3];$$,
    $$            row_data.regular := case when recorded_method then workbook_parts[1]+workbook_parts[2]+workbook_parts[3] else workbook_parts[1] end;
            row_data.additional := case when recorded_method then 0 else workbook_parts[2] end;
            row_data.overtime := case when recorded_method then 0 else workbook_parts[3] end;$$);
  if revised=original then raise exception 'Unexpected workbook amounts.'; end if;
  execute revised;

  original := pg_get_functiondef('public.submit_site_shift_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer,text,date)'::regprocedure);
  revised := replace(original, ' policy jsonb; prior_policy jsonb;', ' policy jsonb; employee_shift jsonb; prior_policy jsonb;');
  if revised=original then raise exception 'Unexpected live policy variables.'; end if;
  original := revised;
  opening_at := strpos(original,' policy := coalesce(policy,s.policy);')+length(' policy := coalesce(policy,s.policy);');
  check_at := strpos(original,' IF s.status <>');
  if opening_at>=check_at or strpos(substring(original from opening_at for check_at-opening_at),'outside the Night Shift window')=0 then
    raise exception 'Unexpected live night opening check.';
  end if;
  revised := left(original,opening_at-1)||E'\n'||substring(original from check_at);
  original := revised;
  opening_at := strpos(original,' open_t := CASE');
  check_at := strpos(original,' win := coalesce');
  if opening_at<1 or check_at<=opening_at then raise exception 'Unexpected live day opening check.'; end if;
  revised := left(original,opening_at-1)||substring(original from check_at);
  original := revised;
  revised := replace(original, $$   if exists(select from payroll_private.liabilities l where l.employee_id=e.emp_id$$,
    $$   employee_shift := payroll_private.apply_employee_shift_policy(policy,
      payroll_private.employee_work_policy(_site_id,e.emp_id,d),_shift_type);
   if _shift_type='night' then
     schedule := payroll_private.night_shift_schedule(employee_shift);
     elapsed := (local_ts::date-d)*1440+extract(epoch from t)::int/60;
     open_minute := case _event when 'morning_in' then schedule[1]-30 when 'morning_out' then schedule[2]
       when 'afternoon_in' then greatest(schedule[2],schedule[3]-30)
       else case when payroll_private.site_break_is_paid(employee_shift,'night') then schedule[1] else schedule[3] end end;
     cutoff := least(schedule[1]-30+1440,schedule[1]+coalesce((employee_shift->>'maxDailyMinutes')::int,720)
       +case when payroll_private.site_break_is_paid(employee_shift,'night') then 0 else schedule[3]-schedule[2] end);
     if schedule is null or elapsed<open_minute or elapsed>=cutoff then
       reason := 'This attendance event is outside the worker’s Night Shift window';
     end if;
   else
     open_t := case _event when 'morning_in' then coalesce(employee_shift->>'morningOpen','06:30')::time
       when 'afternoon_in' then coalesce(employee_shift->>'afternoonOpen','13:30')::time else null end;
     if open_t is not null and t<open_t then reason := 'This check-in opens at '||to_char(open_t,'HH24:MI'); end if;
   end if;
   if reason is not null then null;
   elsif exists(select from payroll_private.liabilities l where l.employee_id=e.emp_id$$);
  if revised=original then raise exception 'Unexpected live worker validation.'; end if;
  execute revised;

  original := pg_get_functiondef('payroll_private.adjacent_shift_overlap(uuid,date,timestamptz,timestamptz)'::regprocedure);
  revised := replace(original,
    $$cross join lateral (select coalesce((select v.policy$$,
    $$cross join lateral (select payroll_private.apply_employee_shift_policy(coalesce((select v.policy$$);
  if revised=original then raise exception 'Unexpected overlap policy lookup.'; end if;
  original := revised;
  revised := replace(original,
    $$desc,v.id limit 1),s.policy) policy) p$$,
    $$desc,v.id limit 1),s.policy),payroll_private.employee_work_policy(l.site_id,p_worker,l.work_date),l.shift_type) policy) p$$);
  if revised=original then raise exception 'Unexpected overlap policy resolution.'; end if;
  execute revised;

  original := pg_get_functiondef('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)'::regprocedure);
  revised := replace(original, $$'attendancePolicy',coalesce(sp.policy,s.policy),$$,
    $$'attendancePolicy',coalesce(sp.policy,s.policy),'workPolicy',payroll_private.employee_work_policy(d.day_site,worker,d.day),$$);
  if revised=original then raise exception 'Unexpected payroll evidence structure.'; end if;
  original := revised;
  revised := replace(original, $$'status',o.status,'minutes',o.minutes$$,
    $$'status',o.status,'minutes',o.minutes,'reason',o.reason$$);
  if revised=original then raise exception 'Unexpected overtime evidence structure.'; end if;
  execute revised;
end $upgrade$;

notify pgrst,'reload schema';
commit;

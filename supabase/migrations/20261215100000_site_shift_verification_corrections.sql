begin;

create function public.save_site_shift_policy(p_site uuid, p_effective date, p_policy jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  today date := (now() at time zone 'Asia/Dhaka')::date;
  site_row public.sites%rowtype;
  selected_days integer[];
  times integer[];
begin
  if auth.uid() is null or not public.is_site_admin() or not public.can_access_site(p_site) then
    raise exception 'Site attendance settings access required.' using errcode='42501';
  end if;
  select * into site_row from public.sites where id=p_site and department='site_office' for update;
  if not found then raise exception 'Choose a Site Office location.'; end if;
  if p_effective is null or p_effective>today or jsonb_typeof(p_policy) is distinct from 'object'
    or payroll_private.night_shift_schedule(p_policy) is null
    or exists(select from unnest(array['morningOpen','morningStart','morningEnd','afternoonOpen','afternoonStart','regularEnd','overtimeThreshold']) k
      where coalesce(p_policy->>k,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
    or coalesce(p_policy->>'overtimeMethod','') not in ('from_regular_end','after_threshold')
    or exists(select from (values ('graceMin',0,120),('maxDailyMinutes',60,1440),('photoWindowMin',1,120),('teamMaxSize',1,200)) x(key,minimum,maximum)
      where case when coalesce(p_policy->>x.key,'') ~ '^[0-9]{1,4}$'
        then (p_policy->>x.key)::int not between x.minimum and x.maximum else true end) then
    raise exception 'Enter valid shift rules and an effective date of today or earlier.';
  end if;
  times := array(select extract(epoch from (p_policy->>key)::time)::int
    from unnest(array['morningOpen','morningStart','morningEnd','afternoonOpen','afternoonStart','regularEnd','overtimeThreshold']) with ordinality t(key,n) order by n);
  if exists(select from generate_series(2,7) i where times[i]<times[i-1])
    or times[3]<=times[2] or times[6]<=times[5] then
    raise exception 'Enter the Day Shift times in order and include both work periods.';
  end if;
  p_policy := jsonb_set(p_policy,'{normalRateOvertime}','true');
  if p_effective=today then
    update public.sites set policy=p_policy where id=p_site and policy is distinct from p_policy;
  else
    select v.working_days into selected_days from public.site_policy_versions v
      where v.site_id=p_site and v.effective_from<=p_effective
      order by v.effective_from desc,v.created_at desc,v.id desc limit 1;
    insert into public.site_policy_versions(site_id,policy,working_days,effective_from,created_by)
      values(p_site,p_policy,coalesce(selected_days,site_row.working_days),p_effective,auth.uid());
  end if;
  insert into public.audit_logs(actor_id,action,subject_id,details)
    values(auth.uid(),'site_shift_policy_saved',p_site,jsonb_build_object('effectiveFrom',p_effective,'policy',p_policy));
end $$;
revoke all on function public.save_site_shift_policy(uuid,date,jsonb) from public,anon,service_role;
grant execute on function public.save_site_shift_policy(uuid,date,jsonb) to authenticated;

-- The legacy pre-site fallback can retain older shift hours for pre-existing evidence.
-- A future effective-dated rate flag must never leak into those earlier payroll dates.
do $upgrade$
declare
  old_definition text := pg_get_functiondef('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)'::regprocedure);
  new_definition text;
begin
  new_definition := replace(old_definition,
    'select p.id,p.policy,p.working_days from public.site_policy_versions p where p.site_id=d.day_site',
    'select p.id,case when p.effective_from>d.day then p.policy-''normalRateOvertime'' else p.policy end as policy,p.working_days from public.site_policy_versions p where p.site_id=d.day_site');
  if new_definition=old_definition then raise exception 'Unexpected calculation_inputs definition.'; end if;
  execute new_definition;
end $upgrade$;

create function public.review_saved_attendance_shifts(
  p_site uuid, p_day date, p_ids uuid[] default null, p_shift text default null, p_reason text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  period date := date_trunc('month',p_day)::date;
  reason text := btrim(coalesce(p_reason,''));
  item record;
  policy jsonb;
  clock_parts integer[];
  changed int := 0;
begin
  perform payroll_private.require_access(actor,p_site,'import');
  perform payroll_private.require_access(actor,p_site,'approve');
  if p_day is null or p_day >= (now() at time zone 'Asia/Dhaka')::date
    or not exists(select from public.sites where id=p_site and department='site_office') then
    raise exception 'Choose a completed attendance date at a Site Office location.';
  end if;
  if p_ids is null and p_shift is null and p_reason is null then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'id',h.id,'code',e.employee_code,'name',e.full_name,'status',h.attendance_status,
      'regular',h.regular_minutes,'additional',h.additional_minutes,'overtime',h.overtime_minutes,
      'remarks',h.remarks,'punches',h.punches,
      'locked',exists(select from payroll_private.liabilities l where l.employee_id=h.employee_id
        and l.month=period and l.status not in ('draft','historical'))
        or payroll_private.history_live_conflict(h.employee_id,p_day)
    ) order by e.full_name,h.id)
    from payroll_private.historical_attendance h join public.employees e on e.id=h.employee_id
    where h.site_id=p_site and h.work_date=p_day and h.shift_type is null and h.source='excel'),'[]');
  end if;
  if coalesce(cardinality(p_ids),0) not between 1 and 500
    or cardinality(p_ids)<>(select count(distinct id) from unnest(p_ids) id)
    or coalesce(p_shift,'') not in ('day','night') or length(reason) not between 5 and 500 then
    raise exception 'Select up to 500 records, choose a shift, and enter a review reason of 5 to 500 characters.';
  end if;
  select coalesce((select v.policy from public.site_policy_versions v
      where v.site_id=p_site and v.effective_from<=p_day
      order by v.effective_from desc,v.created_at desc,v.id desc limit 1),
    (select s.policy from public.sites s where s.id=p_site)) into policy;
  for item in select distinct h.employee_id from payroll_private.historical_attendance h
      where h.site_id=p_site and h.work_date=p_day and h.id=any(p_ids) order by h.employee_id loop
    perform payroll_private.lock_month(item.employee_id,period);
  end loop;
  for item in select h.id,h.employee_id,h.punches,h.actual_break_minutes from payroll_private.historical_attendance h
      where h.site_id=p_site and h.work_date=p_day and h.id=any(p_ids) and h.shift_type is null and h.source='excel'
      order by h.id for update loop
    if exists(select from payroll_private.liabilities l where l.employee_id=item.employee_id
        and l.month=period and l.status not in ('draft','historical'))
      or payroll_private.history_live_conflict(item.employee_id,p_day) then
      raise exception 'A selected record is locked by finalized payroll or conflicting live attendance.';
    end if;
    if item.punches is not null then
      clock_parts := payroll_private.site_shift_work_minutes(
        item.punches-'workbookValidated',policy,p_shift,item.actual_break_minutes);
      if clock_parts is null or clock_parts[1]<=0
        or (p_shift='night' and (clock_parts[5]>=1440 or clock_parts[4]<1440)) then
        raise exception 'A selected record has saved times that do not match this shift. Review the original workbook.';
      end if;
    end if;
    update payroll_private.historical_attendance set shift_type=p_shift where id=item.id;
    insert into public.audit_logs(actor_id,action,subject_id,details)
      values(actor,'historical_attendance_shift_assigned',item.id,
        jsonb_build_object('site',p_site,'date',p_day,'from',null,'to',p_shift,'reason',reason));
    changed := changed+1;
  end loop;
  if changed<>cardinality(p_ids) then
    raise exception 'A selected record changed or is outside this site and date. Reload the list.';
  end if;
  return jsonb_build_object('updated',changed);
end $$;
revoke all on function public.review_saved_attendance_shifts(uuid,date,uuid[],text,text) from public,anon,service_role;
grant execute on function public.review_saved_attendance_shifts(uuid,date,uuid[],text,text) to authenticated;

notify pgrst,'reload schema';
commit;

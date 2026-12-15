begin;

-- Compare actual evidence on adjacent work dates. Empty days and duration-only records
-- have no clock range. An open overnight session retains its configured closing window.
create function payroll_private.adjacent_shift_overlap(
  p_worker uuid, p_day date, p_start timestamptz, p_end timestamptz
) returns boolean language sql stable set search_path='' as $$
  with records as (
    select r.work_date,r.site_id,r.id,r.event,r.recorded_at,b.shift_type,r.recorded_at as decided,0 as priority
    from public.attendance_records r join public.attendance_batches b on b.id=r.batch_id
    where r.employee_id=p_worker and r.work_date in (p_day-1,p_day+1)
      and r.status='confirmed' and (b.gps_verified or b.exception_status='approved')
    union all
    select c.work_date,c.site_id,c.id,c.event,case when c.remove then null else c.proposed_time end,
      coalesce((select b.shift_type from public.attendance_records r
        join public.attendance_batches b on b.id=r.batch_id
        where r.employee_id=p_worker and r.work_date=c.work_date and r.site_id=c.site_id
          and r.status<>'rejected' order by r.recorded_at,r.id limit 1),'day'),c.reviewed_at,1
    from public.attendance_corrections c where c.employee_id=p_worker
      and c.work_date in (p_day-1,p_day+1) and c.status='approved'
  ), effective as (
    select distinct on (work_date,site_id,event) * from records
      order by work_date,site_id,event,priority desc,decided desc nulls last,id desc
  ), live as (
    select work_date,site_id,shift_type,min(recorded_at) as starts,max(recorded_at) as ends,
      (array_agg(event order by recorded_at desc,id desc))[1] as latest
    from effective where recorded_at is not null group by work_date,site_id,shift_type
  ), spans as (
    select h.shift_started_at starts,h.shift_ended_at ends from payroll_private.historical_attendance h
      where h.employee_id=p_worker and h.work_date in (p_day-1,p_day+1)
        and h.shift_started_at is not null and h.shift_ended_at is not null
    union all
    select l.starts,
      case when l.shift_type='night' and l.latest in ('morning_in','afternoon_in') then
        greatest(l.ends,((l.work_date::timestamp + make_interval(mins =>
          least(n.schedule[1]-30+1440,n.schedule[1]+coalesce((p.policy->>'maxDailyMinutes')::int,720)+n.schedule[3]-n.schedule[2])))
          at time zone 'Asia/Dhaka'))
      else l.ends end
    from live l join public.sites s on s.id=l.site_id
    cross join lateral (select coalesce((select v.policy from public.site_policy_versions v
      where v.site_id=l.site_id and v.effective_from<=l.work_date
      order by v.effective_from desc,v.created_at desc,v.id limit 1),s.policy) policy) p
    cross join lateral (select payroll_private.night_shift_schedule(p.policy) schedule) n
  )
  select p_start is not null and p_end is not null and exists(
    select from spans where starts < greatest(p_end,p_start+interval '1 microsecond')
      and greatest(ends,starts+interval '1 microsecond') > p_start)
$$;
revoke all on function payroll_private.adjacent_shift_overlap(uuid,date,timestamptz,timestamptz)
  from public,anon,authenticated,service_role;

do $upgrade$
declare
  original text;
  revised text;
begin
  -- Keep the existing authorization, verification and idempotency logic in the submission RPCs.
  original := pg_get_functiondef('public.submit_site_shift_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer,text,date)'::regprocedure);
  revised := replace(original,'   SELECT coalesce(bool_or',E'   PERFORM pg_advisory_xact_lock(hashtextextended(e.emp_id::text,12904));\n   SELECT coalesce(bool_or');
  if revised=original then raise exception 'Unexpected live shift lock definition.'; end if;
  original := revised;
  revised := replace(original,
    $$   elsif exists(select from public.employees worker where worker.id=e.emp_id and worker.joining_date>d)$$,
    $$   elsif payroll_private.adjacent_shift_overlap(e.emp_id,d,coalesce(
         (select min(r.recorded_at) from public.attendance_records r where r.employee_id=e.emp_id
           and r.work_date=d and r.status='confirmed'),now_ts),now_ts)
      then reason := 'Recorded time overlaps another work date. Review both shifts before saving';
   elsif exists(select from public.employees worker where worker.id=e.emp_id and worker.joining_date>d)$$);
  if revised=original then raise exception 'Unexpected live shift overlap definition.'; end if;
  execute revised;

  original := pg_get_functiondef('public.historical_attendance_request(uuid,date,text,jsonb,boolean)'::regprocedure);
  revised := replace(original,
    '      perform payroll_private.lock_month(row_data.worker,p_month);',
    E'      perform payroll_private.lock_month(row_data.worker,p_month);\n      perform pg_advisory_xact_lock(hashtextextended(row_data.worker::text,12904));');
  if revised=original then raise exception 'Unexpected reviewed shift lock definition.'; end if;
  original := revised;
  revised := replace(original,
    '    elsif duplicate then',
    $$    elsif payroll_private.adjacent_shift_overlap(row_data.worker,row_data.work_date,timestamp_start,timestamp_end) then
      reason := 'Recorded time overlaps another work date. Review both shifts before saving.';
    elsif duplicate then$$);
  if revised=original then raise exception 'Unexpected reviewed shift overlap definition.'; end if;
  execute revised;

  -- Include the evidence rule in the existing versioned payroll input, which also refreshes draft fingerprints.
  original := pg_get_functiondef('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)'::regprocedure);
  revised := replace(original,
    $$'date',d.day,'siteId',d.day_site,'collision',d.collision,$$,
    $$'date',d.day,'siteId',d.day_site,'collision',d.collision,'explicitAbsenceOnly',s.department='site_office',$$);
  if revised=original then raise exception 'Unexpected payroll evidence definition.'; end if;
  execute revised;

  original := pg_get_functiondef('public.review_saved_attendance_shifts(uuid,date,uuid[],text,text)'::regprocedure);
  revised := replace(original,
    $$'remarks',h.remarks,'punches',h.punches,$$,
    $$'remarks',h.remarks,'punches',h.punches,'shiftType',h.shift_type,$$);
  if revised=original then raise exception 'Unexpected review listing definition.'; end if;
  original := revised;
  revised := replace(original,
    $$and h.shift_type is null and h.source='excel'$$,
    $$and h.source in ('excel','manual')$$);
  if revised=original then raise exception 'Unexpected saved shift scope.'; end if;
  original := revised;
  revised := replace(original,
    $$h.id,h.employee_id,h.punches,h.actual_break_minutes$$,
    $$h.id,h.employee_id,h.punches,h.actual_break_minutes,h.shift_type$$);
  if revised=original then raise exception 'Unexpected audit evidence definition.'; end if;
  original := revised;
  revised := replace(original,
    $$order by h.id for update loop$$,
    $$and h.shift_type is distinct from p_shift order by h.id for update loop$$);
  if revised=original then raise exception 'Unexpected saved correction definition.'; end if;
  original := revised;
  revised := replace(original,
    $$'from',null,'to',p_shift$$,
    $$'from',item.shift_type,'to',p_shift$$);
  if revised=original then raise exception 'Unexpected saved shift audit definition.'; end if;
  original := revised;
  revised := replace(original,
    $$item.punches-'workbookValidated',policy,p_shift,item.actual_break_minutes$$,
    $$item.punches-'workbookValidated'-'breakMinutes',policy,p_shift,
        coalesce(item.actual_break_minutes,(item.punches->>'breakMinutes')::int)$$);
  if revised=original then raise exception 'Unexpected saved punch metadata definition.'; end if;
  execute revised;
end $upgrade$;

notify pgrst,'reload schema';
commit;

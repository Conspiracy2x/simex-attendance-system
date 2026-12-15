begin;

alter table public.attendance_batches add column shift_type text not null default 'day'
  check (shift_type in ('day','night'));
alter table payroll_private.historical_attendance
  add column shift_type text check (shift_type in ('day','night')),
  add column actual_break_minutes int check (actual_break_minutes between 0 and 1439),
  add column shift_started_at timestamptz,
  add column shift_ended_at timestamptz;

create function payroll_private.night_shift_schedule(p jsonb) returns int[]
language plpgsql immutable set search_path='' as $$
declare v jsonb := p->'nightShift'; mins int[]; i int;
begin
  if v is null then return array[1200,1440,1500,1740]; end if;
  if jsonb_typeof(v) <> 'object' or exists(select from unnest(array['start','breakStart','breakEnd','end']) k
    where coalesce(v->>k,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then return null; end if;
  mins := array(select extract(epoch from (v->>k)::time)::int/60
    from unnest(array['start','breakStart','breakEnd','end']) with ordinality t(k,n) order by n);
  if mins[1]<720 or mins[4]>=720 then return null; end if;
  for i in 2..4 loop
    if mins[i]<mins[1] then mins[i]:=mins[i]+1440; end if;
    if mins[i]<=mins[i-1] then return null; end if;
  end loop;
  return mins;
end $$;

create function public.validate_night_shift_policy() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and new.department='site_office' and old.policy->'normalRateOvertime'='true'::jsonb then
    new.policy := jsonb_set(new.policy,'{normalRateOvertime}','true'::jsonb);
  end if;
  if new.department='site_office' and payroll_private.night_shift_schedule(new.policy) is null then
    raise exception 'Use an evening start, an ordered break, and a morning end for Night Shift.';
  end if;
  return new;
end $$;
create trigger validate_night_shift_policy before insert or update of policy on public.sites
for each row execute function public.validate_night_shift_policy();

-- Result: regular, additional, overtime, checkout and start relative to the work date,
-- actual break (NULL without evidence), or NULL if punches/break are inconsistent.
create function payroll_private.site_shift_work_minutes(p jsonb, policy jsonb, shift text, break_minutes int)
returns int[] language plpgsql immutable set search_path='' as $$
declare
  schedule int[]; t int[] := array[]::int[]; n int; i int; a int; z int;
  elapsed int := 0; gaps int := 0; regular int := 0; additional int; overtime int := 0;
  enrolled_start int; enrolled_end int; previous_end int; threshold int; floor_ot int;
  extra_break int; reduce_by int; known_break int;
begin
  if jsonb_typeof(p) is distinct from 'object' or break_minutes not between 0 and 1439 then return null; end if;
  if exists(select from jsonb_each(p) k where k.key not in ('mi','mo','ai','fo','oi','oo')
    or (k.value<>'null'::jsonb and (jsonb_typeof(k.value)<>'number' or k.value::text !~ '^[0-9]{1,4}$'))) then return null; end if;
  if shift='night' then
    schedule := payroll_private.night_shift_schedule(policy);
    if schedule is null then return null; end if;
    threshold := schedule[4]; floor_ot := threshold;
  else
    schedule := array[
      extract(epoch from coalesce(policy->>'morningStart','07:00')::time)::int/60,
      extract(epoch from coalesce(policy->>'morningEnd','12:00')::time)::int/60,
      extract(epoch from coalesce(policy->>'afternoonStart','14:00')::time)::int/60,
      extract(epoch from coalesce(policy->>'regularEnd','17:00')::time)::int/60];
    threshold := extract(epoch from coalesce(policy->>'overtimeThreshold','17:30')::time)::int/60;
    floor_ot := greatest(schedule[4],case when policy->>'overtimeMethod'='from_regular_end' then schedule[4] else threshold end);
  end if;
  foreach n in array array[(p->>'mi')::int,(p->>'mo')::int,(p->>'ai')::int,(p->>'fo')::int,(p->>'oi')::int,(p->>'oo')::int] loop
    if n not between 0 and 1439 then return null; end if;
    if n<720 and shift='night' then n := n+1440; end if;
    t := array_append(t,n);
  end loop;
  if t[1] is null and t[3] is null then return null; end if;
  for i in 1..5 by 2 loop
    a := t[i]; z := t[i+1];
    if a is null and z is null then continue; end if;
    if a is null or z is null or z<=a or a<previous_end then return null; end if;
    enrolled_start := coalesce(enrolled_start,a); enrolled_end := z;
    gaps := gaps + coalesce(a-previous_end,0);
    previous_end := z; elapsed := elapsed+z-a;
    regular := regular + greatest(0,least(z,schedule[2])-greatest(a,schedule[1]))
      + greatest(0,least(z,schedule[4])-greatest(a,schedule[3]));
    if z>threshold then overtime := overtime+greatest(0,z-greatest(a,floor_ot)); end if;
    if policy->'workedBreakOvertime'='true'::jsonb then
      overtime := overtime+greatest(0,least(z,schedule[3])-greatest(a,schedule[2]));
    end if;
  end loop;
  if enrolled_end-enrolled_start>1440 then return null; end if;
  additional := elapsed-regular-overtime;
  extra_break := greatest(coalesce(break_minutes,0)-gaps,0);
  if additional<0 or extra_break>=elapsed then return null; end if;
  if break_minutes is not null or (t[2] is not null and t[3] is not null) then
    known_break := greatest(greatest(coalesce(t[3]-t[2],0),0),coalesce(break_minutes,0));
  end if;
  -- Gaps between shift pairs are already excluded. Deduct additional unpaid time once.
  reduce_by := least(regular,extra_break); regular := regular-reduce_by; extra_break := extra_break-reduce_by;
  reduce_by := least(additional,extra_break);
  return array[regular,additional-reduce_by,overtime-(extra_break-reduce_by),enrolled_end,enrolled_start,known_break];
end $$;
revoke all on function payroll_private.night_shift_schedule(jsonb),
  payroll_private.site_shift_work_minutes(jsonb,jsonb,text,int), public.validate_night_shift_policy()
from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.submit_site_shift_attendance(_client_ref uuid,_site_id uuid,_team_id uuid,_mode text,_event text,_employee_ids uuid[],_lat double precision,_lng double precision,_accuracy double precision,_photo_paths text[],_gps_age_s integer,_shift_type text,_work_date date) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.sites; existing public.attendance_batches; b_id uuid; now_ts timestamptz := now(); local_ts timestamp := now() AT TIME ZONE 'Asia/Dhaka'; d date; t time; dist double precision; inside boolean; p text; e record; skipped jsonb := '[]'::jsonb; n int := 0; reason text; win int; open_t time; mi boolean; mo boolean; ai boolean; fo boolean;
 policy jsonb; prior_policy jsonb; schedule int[]; prior_schedule int[];
 elapsed int; cutoff int; open_minute int;
BEGIN
 d := local_ts::date; t := local_ts::time;
 IF auth.uid() IS NULL OR NOT public.can_access_site(_site_id) THEN RAISE EXCEPTION 'You are not allowed to record attendance for this site.'; END IF;
 IF _shift_type is null or _shift_type not in ('day','night') OR _client_ref IS NULL OR _mode NOT IN ('team','custom','individual','qr') OR _event NOT IN ('morning_in','morning_out','afternoon_in','final_out') THEN RAISE EXCEPTION 'Invalid attendance request.'; END IF;
 IF coalesce(array_length(_employee_ids,1),0) = 0 THEN RAISE EXCEPTION 'Select at least one worker.'; END IF;
 IF array_length(_employee_ids,1) > 500 THEN RAISE EXCEPTION 'Too many workers in one submission.'; END IF;
 IF _mode = 'qr' AND array_length(_employee_ids,1) <> 1 THEN RAISE EXCEPTION 'A QR scan records one worker at a time.'; END IF;
 SELECT * INTO existing FROM public.attendance_batches WHERE client_ref=_client_ref;
 IF FOUND THEN
  IF existing.submitted_by <> auth.uid() OR existing.site_id <> _site_id THEN RAISE EXCEPTION 'Invalid attendance request.'; END IF;
  RETURN jsonb_build_object('batch_id',existing.id,'recorded',(SELECT count(*) FROM public.attendance_records r WHERE r.batch_id=existing.id),'skipped','[]'::jsonb,'gps_verified',existing.gps_verified,'distance_m',existing.distance_m,'duplicate',true);
 END IF;
 SELECT * INTO s FROM public.sites WHERE id=_site_id;
 if s.department <> 'site_office' then raise exception 'Choose a Site Office location.'; end if;
 if _shift_type='night' then
  select v.policy into prior_policy from public.site_policy_versions v where v.site_id=_site_id and v.effective_from<=d-1
    order by v.effective_from desc,v.created_at desc,v.id limit 1;
  prior_policy:=coalesce(prior_policy,s.policy-'nightShift');
  prior_schedule := payroll_private.night_shift_schedule(prior_policy);
  cutoff := least(prior_schedule[1]-30+1440,
    prior_schedule[1]+coalesce((prior_policy->>'maxDailyMinutes')::int,720)+prior_schedule[3]-prior_schedule[2]);
  if extract(epoch from t)::int/60 < cutoff-1440 then d:=d-1; end if;
 end if;
 if _work_date is not null and _work_date<>d then
  raise exception 'This shift has changed since capture. Select the active shift and capture it again.';
 end if;
 select v.policy into policy from public.site_policy_versions v where v.site_id=_site_id and v.effective_from<=d
  order by v.effective_from desc,v.created_at desc,v.id limit 1;
 policy := coalesce(policy,s.policy);
 if _shift_type='night' then
  schedule:=payroll_private.night_shift_schedule(policy);
  elapsed:=(local_ts::date-d)*1440+extract(epoch from t)::int/60;
  open_minute:=case _event when 'morning_in' then schedule[1]-30 when 'morning_out' then schedule[2]
    when 'afternoon_in' then greatest(schedule[2],schedule[3]-30) else schedule[3] end;
  cutoff := least(schedule[1]-30+1440,schedule[1]+coalesce((policy->>'maxDailyMinutes')::int,720)+schedule[3]-schedule[2]);
  if schedule is null or elapsed<open_minute or elapsed>=cutoff then
   raise exception 'This attendance event is outside the Night Shift window.';
  end if;
 end if;
 IF s.status <> 'active' THEN RAISE EXCEPTION 'This site is not active.'; END IF;
 IF s.latitude IS NULL OR s.longitude IS NULL OR (s.boundary_type='polygon' AND (s.polygon IS NULL OR jsonb_typeof(s.polygon::jsonb) <> 'array' OR jsonb_array_length(s.polygon::jsonb) < 3)) THEN RAISE EXCEPTION 'This site has no valid location boundary yet. Ask an Admin to set it.'; END IF;
 IF _lat IS NULL OR _lng IS NULL OR _lat NOT BETWEEN -90 AND 90 OR _lng NOT BETWEEN -180 AND 180 THEN RAISE EXCEPTION 'A location reading is required.'; END IF;
 IF _accuracy IS NULL OR _accuracy < 0 THEN RAISE EXCEPTION 'A location reading with its accuracy is required.'; END IF;
 IF _gps_age_s IS NULL OR _gps_age_s < 0 OR _gps_age_s > 600 THEN RAISE EXCEPTION 'Your location reading is too old. Check your location again and record this attendance again.'; END IF;
 IF _team_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.teams tm WHERE tm.id=_team_id AND tm.site_id=_site_id) THEN RAISE EXCEPTION 'That team does not belong to this site.'; END IF;
 dist := public.geo_distance_m(s.latitude,s.longitude,_lat,_lng);
 inside := CASE WHEN s.boundary_type='polygon' THEN public.point_in_polygon(_lat,_lng,s.polygon) ELSE dist <= s.radius_m END;
 IF NOT inside THEN RAISE EXCEPTION 'You are outside the site boundary (about % m from the site centre). Attendance can only be recorded inside the site.', round(dist); END IF;
 IF _accuracy > s.max_gps_accuracy_m THEN RAISE EXCEPTION 'Your location reading is not accurate enough (within % m is required).', s.max_gps_accuracy_m; END IF;
 open_t := CASE WHEN _shift_type='night' THEN NULL ELSE CASE _event WHEN 'morning_in' THEN coalesce(policy->>'morningOpen','06:30')::time WHEN 'afternoon_in' THEN coalesce(policy->>'afternoonOpen','13:30')::time ELSE NULL END END;
 IF open_t IS NOT NULL AND t < open_t THEN RAISE EXCEPTION 'This check-in opens at %.', to_char(open_t,'HH24:MI'); END IF;
 win := coalesce((policy->>'photoWindowMin')::int, 15);
 IF _mode = 'qr' THEN
  IF coalesce(array_length(_photo_paths,1),0) > 0 THEN RAISE EXCEPTION 'QR attendance does not take photographs.'; END IF;
 ELSE
  IF coalesce(array_length(_photo_paths,1),0) = 0 THEN RAISE EXCEPTION 'At least one live photograph is required.'; END IF;
  IF array_length(_photo_paths,1) > 6 THEN RAISE EXCEPTION 'Too many photographs in one submission.'; END IF;
  FOREACH p IN ARRAY _photo_paths LOOP
   IF p NOT LIKE _site_id::text||'/%' OR NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='attendance-photos' AND o.name=p AND o.owner_id=auth.uid()::text AND o.created_at > now_ts - make_interval(mins=>win)) THEN
    RAISE EXCEPTION 'A photograph is missing or was taken too long ago. Take a new photograph and try again.';
   END IF;
  END LOOP;
 END IF;
 INSERT INTO public.attendance_batches(client_ref,site_id,team_id,mode,event,work_date,submitted_by,submitted_at,latitude,longitude,accuracy_m,distance_m,gps_verified,exception_reason,exception_status,shift_type)
  VALUES(_client_ref,_site_id,_team_id,_mode,_event,d,auth.uid(),now_ts,_lat,_lng,_accuracy,dist,true,NULL,NULL,_shift_type) RETURNING id INTO b_id;
 IF _mode <> 'qr' THEN
  INSERT INTO public.attendance_photos(batch_id,site_id,storage_path,bytes)
   SELECT b_id,_site_id,o.name,nullif(o.metadata->>'size','')::int FROM storage.objects o WHERE o.bucket_id='attendance-photos' AND o.name=ANY(_photo_paths);
 END IF;
 FOR e IN SELECT u.id AS req_id, em.id AS emp_id, em.site_id, em.status FROM (SELECT DISTINCT x AS id FROM unnest(_employee_ids) x) u LEFT JOIN public.employees em ON em.id=u.id ORDER BY u.id LOOP
  reason := NULL;
  IF e.emp_id IS NULL OR e.site_id <> _site_id THEN reason := 'Not assigned to this site';
  ELSIF e.status <> 'active' THEN reason := 'Not an active worker';
  ELSE
   PERFORM payroll_private.lock_month(e.emp_id,date_trunc('month',d)::date);
   PERFORM pg_advisory_xact_lock(hashtextextended(e.emp_id::text||d::text,0));
   SELECT coalesce(bool_or(r.event='morning_in'),false),coalesce(bool_or(r.event='morning_out'),false),coalesce(bool_or(r.event='afternoon_in'),false),coalesce(bool_or(r.event='final_out'),false) INTO mi,mo,ai,fo FROM public.attendance_records r WHERE r.employee_id=e.emp_id AND r.work_date=d AND r.status<>'rejected';
   if exists(select from payroll_private.liabilities l where l.employee_id=e.emp_id and l.month=date_trunc('month',d)::date
      and l.status not in ('draft','historical')) then reason := 'Payroll is already approved or paid for this month';
   elsif exists(select from payroll_private.historical_attendance h where h.employee_id=e.emp_id and h.work_date=d)
      then reason := 'Reviewed attendance already exists on this work date';
   elsif exists(select from public.attendance_records r join public.attendance_batches b on b.id=r.batch_id
       where r.employee_id=e.emp_id and r.work_date=d and r.status<>'rejected' and b.shift_type<>_shift_type)
      then reason := 'Attendance already exists for another shift on this work date';
   elsif exists(select from public.employees worker where worker.id=e.emp_id and worker.joining_date>d)
      then reason := 'The worker had not joined on this work date';
   else
   reason := CASE _event
    WHEN 'morning_in' THEN CASE WHEN mi OR mo OR ai OR fo THEN 'Already has attendance today' END
    WHEN 'morning_out' THEN CASE WHEN NOT mi THEN 'Not checked in this morning' WHEN mo OR ai OR fo THEN 'Already checked out' END
    WHEN 'afternoon_in' THEN CASE WHEN ai OR fo THEN 'Already recorded' END
    ELSE CASE WHEN fo THEN 'Already checked out' WHEN NOT (ai OR (mi AND NOT mo)) THEN 'Not currently checked in' END END;
   end if;
  END IF;
  IF reason IS NULL THEN
   INSERT INTO public.attendance_records(batch_id,employee_id,site_id,work_date,event,recorded_at,recorded_by,status) VALUES(b_id,e.emp_id,_site_id,d,_event,now_ts,auth.uid(),'confirmed');
   n := n+1;
  ELSE skipped := skipped || jsonb_build_object('employee_id',e.req_id,'reason',reason); END IF;
 END LOOP;
 IF n = 0 THEN RAISE EXCEPTION 'No workers could be recorded: %.', coalesce(skipped->0->>'reason','none selected'); END IF;
 INSERT INTO public.audit_logs(actor_id,action,subject_id,details) VALUES(auth.uid(),'attendance_submitted',b_id,jsonb_build_object('site',_site_id,'team',_team_id,'event',_event,'mode',_mode,'shiftType',_shift_type,'workDate',d,'recorded',n,'skipped',jsonb_array_length(skipped),'distance_m',round(dist),'accuracy_m',round(_accuracy)));
 RETURN jsonb_build_object('batch_id',b_id,'recorded',n,'skipped',skipped,'gps_verified',true,'distance_m',dist,'duplicate',false,'recorded_at',extract(epoch FROM now_ts)::bigint);
END $$;
revoke all on function public.submit_site_shift_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer,text,date) from public,anon,authenticated,service_role;
grant execute on function public.submit_site_shift_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer,text,date) to authenticated;
CREATE OR REPLACE FUNCTION public.submit_attendance(_client_ref uuid,_site_id uuid,_team_id uuid,_mode text,_event text,_employee_ids uuid[],_lat double precision,_lng double precision,_accuracy double precision,_photo_paths text[],_gps_age_s integer) returns jsonb language sql security definer set search_path='' as $$
 select public.submit_site_shift_attendance($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'day',null);
$$;


create or replace function public.historical_attendance_request(p_site uuid, p_month date, p_action text, p_rows jsonb default '[]', p_overtime_reviewed boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); last_day date; row_data record; result jsonb := '[]';
  reason text; duplicate boolean; inserted integer := 0;
  manual boolean := p_action in ('manual_check','manual_save','manual_roster');
  today date := (now() at time zone 'Asia/Dhaka')::date;
  punch_minutes int; local_now timestamp := now() at time zone 'Asia/Dhaka';
  minute_now int := extract(hour from local_now)::int*60+extract(minute from local_now)::int;
  policy jsonb; amount_parts integer[]; workbook_parts integer[];
  stored_punches jsonb; workbook_issue text;
  explicit_shift boolean; regular_limit int; scheduled_break_start int; scheduled_break_end int; timestamp_start timestamptz; timestamp_end timestamptz; actual_break int;
  workbook_check boolean := p_action='check_excel';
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
    if workbook_check then p_action := 'check'; end if;
  end if;
  if p_month is null or extract(day from p_month)<>1
    or p_month>date_trunc('month',today)::date then
    raise exception 'Select the current month or an earlier month.';
  end if;
  last_day := (p_month+interval '1 month - 1 day')::date;
  if not manual then last_day := least(last_day,today-1); end if;

  if p_action='roster' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'code',e.employee_code,'name',e.full_name,'staffType',e.staff_type,'designation',e.designation,'teamId',case when e.site_id=p_site then e.team_id end) order by e.full_name,e.id)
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
        x.value->>'shiftType' as shift_type, x.value->>'importMode' as import_mode, x.value->'exceptionConfirmed' is not distinct from 'true'::jsonb as exception_confirmed, btrim(coalesce(x.value->>'exceptionReason','')) as exception_reason,
        (x.value->>'breakMinutes')::int as break_minutes, (x.value->>'totalMinutes')::int as total_minutes,
        nullif(x.value->'punches','null'::jsonb) as punches, btrim(coalesce(x.value->>'remarks','')) as remarks
      from jsonb_array_elements(p_rows) with ordinality x
    )
    select source.*, count(*) over (partition by worker,work_date)>1 as repeated
    from source order by line
  loop
    reason := null;
    amount_parts := null;
    workbook_parts := null;
    workbook_issue := null;
    stored_punches := row_data.punches;
    policy := null; regular_limit := null;
    explicit_shift := row_data.shift_type is not null;
    timestamp_start := null; timestamp_end := null; actual_break := row_data.break_minutes;
    if row_data.punches is not null or explicit_shift then
      select coalesce(v.policy,s.policy) into policy from public.sites s
      left join lateral (select p.policy from public.site_policy_versions p where p.site_id=s.id
        order by (p.effective_from<=row_data.work_date) desc,
          case when p.effective_from<=row_data.work_date then p.effective_from end desc,
          p.effective_from,p.created_at desc,p.id limit 1) v on true
      where s.id=p_site;
      if explicit_shift then
        if row_data.shift_type='night' then
          regular_limit := (payroll_private.night_shift_schedule(policy))[2]-(payroll_private.night_shift_schedule(policy))[1]
            +(payroll_private.night_shift_schedule(policy))[4]-(payroll_private.night_shift_schedule(policy))[3];
        else
          regular_limit := extract(epoch from (coalesce(policy->>'morningEnd','12:00')::time-coalesce(policy->>'morningStart','07:00')::time
            + (coalesce(policy->>'regularEnd','17:00')::time-coalesce(policy->>'afternoonStart','14:00')::time)))::int/60;
        end if;
      end if;
    end if;
    if row_data.punches is not null then
      if manual and not explicit_shift then
        amount_parts := payroll_private.manual_work_minutes(row_data.punches,policy);
        punch_minutes := coalesce(amount_parts[1]+amount_parts[2]+amount_parts[3],-1);
      else
        punch_minutes := null;
        if explicit_shift or row_data.exception_reason<>'' then
          workbook_parts := payroll_private.site_shift_work_minutes(row_data.punches,policy,coalesce(row_data.shift_type,'day'),row_data.break_minutes);
        else
          workbook_parts := payroll_private.workbook_shift_minutes(row_data.punches,policy,row_data.break_minutes);
        end if;
        if row_data.shift_type='night' then
          scheduled_break_start := (payroll_private.night_shift_schedule(policy))[2];
          scheduled_break_end := (payroll_private.night_shift_schedule(policy))[3];
        else
          scheduled_break_start := extract(epoch from coalesce(policy->>'morningEnd','12:00')::time)::int/60;
          scheduled_break_end := extract(epoch from coalesce(policy->>'afternoonStart','14:00')::time)::int/60;
        end if;
        if workbook_parts is null then
          workbook_issue := 'Review the shift times and break. Use complete shift pairs within a 24-hour span.';
        elsif explicit_shift and workbook_parts[6] is null
          and workbook_parts[5]<scheduled_break_end and workbook_parts[4]>scheduled_break_start then
          workbook_issue := 'Enter the actual break duration, including zero if the whole scheduled break was worked.';
        elsif row_data.work_date+workbook_parts[4]/1440>=today
          and (row_data.work_date+workbook_parts[4]/1440>today or workbook_parts[4]%1440>minute_now) then
          workbook_issue := 'This overnight shift has not finished yet in Bangladesh.';
        elsif row_data.exception_reason='' and workbook_parts[1]+workbook_parts[2]+workbook_parts[3]>
          coalesce((policy->>'maxDailyMinutes')::int,720) then
          workbook_issue := 'The working time exceeds the maximum allowed by this date’s attendance policy.';
        elsif row_data.exception_reason='' and
          ((row_data.total_minutes is not null and row_data.total_minutes<>workbook_parts[1]+workbook_parts[2]+workbook_parts[3])
          or ((row_data.regular is not null or row_data.additional is not null or row_data.overtime is not null)
            and (coalesce(row_data.regular,0)::bigint+coalesce(row_data.additional,0)+coalesce(row_data.overtime,0)
              <> workbook_parts[1]+workbook_parts[2]+workbook_parts[3]))) then
          workbook_issue := 'The supplied working hours do not match the shift times after the unpaid break. Review the row.';
        elsif row_data.import_mode='use_hours' and row_data.exception_reason<>''
          and row_data.regular is null and row_data.additional is null and row_data.overtime is null
          and row_data.total_minutes is not null and row_data.total_minutes<>workbook_parts[1]+workbook_parts[2]+workbook_parts[3] then
          workbook_issue := 'Break down the supplied total into regular, additional or overtime hours before confirming this exception.';
        elsif row_data.import_mode is not null and row_data.exception_reason='' and
          ((row_data.regular is not null and row_data.regular<>workbook_parts[1])
            or (row_data.additional is not null and row_data.additional<>workbook_parts[2])
            or (row_data.overtime is not null and row_data.overtime<>workbook_parts[3])) then
          workbook_issue := 'The supplied breakdown differs from this date’s shift policy. Review the row or confirm a supplied-hours exception.';
        elsif row_data.exception_reason='' and row_data.overtime>workbook_parts[3] then
          workbook_issue := 'The supplied overtime exceeds the time eligible under this date’s attendance policy.';
        else
          if row_data.import_mode='calculate' or (row_data.regular is null and row_data.additional is null and row_data.overtime is null) then
            row_data.regular := workbook_parts[1];
            row_data.additional := workbook_parts[2];
            row_data.overtime := workbook_parts[3];
          else
            row_data.regular := coalesce(row_data.regular,0);
            row_data.additional := coalesce(row_data.additional,0);
            row_data.overtime := coalesce(row_data.overtime,0);
          end if;
          if explicit_shift or row_data.exception_reason<>'' then
            timestamp_start := (row_data.work_date+make_interval(mins=>workbook_parts[5])) at time zone 'Asia/Dhaka';
            timestamp_end := (row_data.work_date+make_interval(mins=>workbook_parts[4])) at time zone 'Asia/Dhaka';
            actual_break := workbook_parts[6];
          end if;
          stored_punches := row_data.punches || jsonb_build_object('workbookValidated',true);
          if row_data.break_minutes is not null then
            stored_punches := stored_punches || jsonb_build_object('breakMinutes',row_data.break_minutes);
          end if;
        end if;
      end if;
    else
      punch_minutes := null;
    end if;
    select exists(select from payroll_private.historical_attendance h
      where h.employee_id=row_data.worker and h.work_date=row_data.work_date) into duplicate;
    if row_data.repeated then
      reason := 'This employee and date appear more than once in the selection.';
    elsif not manual and row_data.work_date>=today then
      reason := 'Import only completed dates before today in Bangladesh.';
    elsif row_data.work_date is null or row_data.work_date not between p_month and last_day or row_data.work_date>today then
      reason := 'Use a date in the selected month.';
    elsif (explicit_shift and row_data.shift_type not in ('day','night')) or row_data.break_minutes not between 0 and 1439 then
      reason := 'Choose a valid shift and actual break duration.';
    elsif row_data.import_mode is not null and row_data.import_mode not in ('calculate','use_hours') then
      reason := 'Choose a supported attendance import mode.';
    elsif row_data.exception_reason<>'' and (manual or row_data.import_mode='calculate' or not row_data.exception_confirmed or length(row_data.exception_reason) not between 5 and 500
        or not payroll_private.can(actor,p_site,'approve')) then
      reason := 'Historical policy exceptions require payroll approval access and a reason of 5 to 500 characters.';
    elsif manual and row_data.work_date=today and (row_data.status='absent'
        or (row_data.status in ('present','half_day') and (row_data.punches is null
          or (explicit_shift and (timestamp_end is null or timestamp_end>now()))
          or (not explicit_shift and exists(select from jsonb_each_text(row_data.punches) t where t.value ~ '^[0-9]{1,4}$'
            and t.value::int>minute_now))))) then
      reason := 'For today, use completed shift times or approved leave. Record absence after the day ends.';
    elsif workbook_issue is not null then
      reason := workbook_issue;
    elsif explicit_shift and row_data.exception_reason='' and
      (row_data.regular>regular_limit or
        coalesce(row_data.regular,0)::bigint+coalesce(row_data.additional,0)+coalesce(row_data.overtime,0)>
          coalesce((policy->>'maxDailyMinutes')::int,720)) then
      reason := 'The supplied hours exceed this shift policy. Review the breakdown or confirm a historical policy exception.';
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
    elsif not manual and row_data.exception_reason='' and row_data.total_minutes is not null
      and row_data.total_minutes<>row_data.regular+row_data.additional+row_data.overtime then
      reason := 'The supplied total does not match the regular, additional and overtime hours.';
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
        regular_minutes,additional_minutes,overtime_minutes,attendance_status,overtime_reviewed,reviewed_by,source,punches,remarks,shift_type,actual_break_minutes,shift_started_at,shift_ended_at)
      values (p_site,row_data.worker,row_data.work_date,row_data.regular,row_data.additional,row_data.overtime,
        row_data.status,reviewed and not explicit_shift and row_data.overtime>0,actor,
        case when manual then 'manual' else 'excel' end,stored_punches,row_data.remarks,
        row_data.shift_type,actual_break,timestamp_start,timestamp_end);
      if row_data.exception_reason<>'' then
        perform payroll_private.audit_event(p_site,actor,'historical_shift_exception',row_data.worker,
          jsonb_build_object('date',row_data.work_date,'shiftType',row_data.shift_type,'reason',row_data.exception_reason));
      end if;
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
    if workbook_check then
      result := result || jsonb_build_array(jsonb_build_object('issue',reason,'hours',case when reason is null then
        jsonb_build_object('regularMinutes',row_data.regular,'additionalMinutes',row_data.additional,
          'overtimeMinutes',row_data.overtime,'punches',stored_punches,'shiftType',row_data.shift_type) end));
    elsif p_action='check' then result := result || jsonb_build_array(reason); end if;
  end loop;
  if p_action='check' then return result; end if;
  perform payroll_private.audit_event(p_site,actor,case when manual then 'manual_attendance_recorded' else 'historical_attendance_import' end,null,
    jsonb_build_object('month',p_month,'rows',inserted,'overtimeReviewed',reviewed));
  return jsonb_build_object('saved',inserted);
end $$;

CREATE OR REPLACE FUNCTION public.attendance_days(_from date,_to date,_site_id uuid DEFAULT NULL,_employee_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb; allowed uuid[];
BEGIN
 IF _from IS NULL OR _to IS NULL OR _to < _from OR _to - _from > 92 THEN RAISE EXCEPTION 'Choose a period of up to three months.'; END IF;
 allowed := ARRAY(SELECT st.id FROM public.sites st WHERE public.can_access_site(st.id) AND (_site_id IS NULL OR st.id=_site_id));
 WITH base AS (
  SELECT r.employee_id,r.work_date,r.event,r.recorded_at FROM public.attendance_records r WHERE r.status='confirmed' AND r.work_date BETWEEN _from AND _to AND r.site_id=ANY(allowed) AND (_employee_id IS NULL OR r.employee_id=_employee_id)
 ), corr AS (
  SELECT DISTINCT ON (c.employee_id,c.work_date,c.event) c.employee_id,c.work_date,c.event,c.proposed_time,c.remove FROM public.attendance_corrections c WHERE c.status='approved' AND c.work_date BETWEEN _from AND _to AND c.site_id=ANY(allowed) AND (_employee_id IS NULL OR c.employee_id=_employee_id) ORDER BY c.employee_id,c.work_date,c.event,c.reviewed_at DESC
 ), merged AS (
  SELECT employee_id,work_date,event, CASE WHEN c.event IS NULL THEN b.recorded_at WHEN c.remove THEN NULL ELSE c.proposed_time END AS ts, (c.event IS NOT NULL) AS corrected
  FROM base b FULL JOIN corr c USING (employee_id,work_date,event)
 ), days AS (
  SELECT employee_id,work_date,
   max(extract(epoch FROM ts)::bigint) FILTER (WHERE event='morning_in') AS mi, max(extract(epoch FROM ts)::bigint) FILTER (WHERE event='morning_out') AS mo,
   max(extract(epoch FROM ts)::bigint) FILTER (WHERE event='afternoon_in') AS ai, max(extract(epoch FROM ts)::bigint) FILTER (WHERE event='final_out') AS fo, bool_or(corrected) AS corrected
  FROM merged WHERE ts IS NOT NULL GROUP BY employee_id,work_date)
 SELECT coalesce(jsonb_agg(jsonb_build_array(days.employee_id,work_date,mi,mo,ai,fo,corrected,
    jsonb_build_object('code',employee.employee_code,'name',employee.full_name,'staffType',employee.staff_type,'designation',employee.designation),
    (select b.shift_type from public.attendance_records r join public.attendance_batches b on b.id=r.batch_id
      where r.employee_id=days.employee_id and r.work_date=days.work_date and r.site_id=any(allowed) and r.status='confirmed'
      order by r.recorded_at,r.id limit 1))),'[]'::jsonb)
 INTO result FROM days JOIN public.employees employee ON employee.id=days.employee_id;
 RETURN result;
END $$;

create or replace function public.reviewed_attendance_days(p_site uuid,p_from date,p_to date,p_worker uuid default null,
  p_after_date date default null,p_after_worker uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or p_site is null or not public.can_access_site(p_site) then
    raise exception 'Site attendance access required.' using errcode='42501'; end if;
  if p_from is null or p_to is null or p_to-p_from not between 0 and 92 then
    raise exception 'Select up to 93 days.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.date,x."employeeId") from (
    select h.employee_id as "employeeId",h.work_date as date,h.source,h.punches,h.remarks,h.office_work as office,h.shift_type as "shiftType",h.actual_break_minutes as "breakMinutes",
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
    ) || coalesce((select jsonb_build_object('shiftType',b.shift_type) from public.attendance_records r
      join public.attendance_batches b on b.id=r.batch_id
      where r.employee_id=worker and r.work_date=d.day and r.site_id=d.day_site and r.status='confirmed' and b.shift_type='night'
      limit 1),'{}') || case
      when hi.id is null then '{}'::jsonb
      when hi.site_id<>d.day_site or payroll_private.history_live_conflict(worker,d.day)
        then jsonb_build_object('historicalConflict',true)
      else jsonb_build_object('historical',jsonb_build_object(
        'id',hi.id,'regularMinutes',hi.regular_minutes,'additionalMinutes',hi.additional_minutes,
        'overtimeMinutes',hi.overtime_minutes,'status',hi.attendance_status,'overtimeReviewed',hi.overtime_reviewed) ||
        case when hi.shift_type is not null then jsonb_build_object('shiftType',hi.shift_type,'source',hi.source) else '{}'::jsonb end ||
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

create or replace function public.payroll_monthly_register_days(p_site uuid,p_month date,p_workers uuid[])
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
      'employeeId',r.id,'staffType',e.staff_type,'status',l.status,'payrollHere',l.site_id=p_site,'net',case when l.site_id=p_site then l.net::text end,
      'calculation',case when l.id is null or l.site_id<>p_site then null else jsonb_build_object(
        'regular',l.calculation->'regular','overtime',l.calculation->'overtime',
        'dailyHours',case when l.status='historical' then l.calculation->'dailyHours' end,
        'dailyEarnings',case when l.status='historical' then l.calculation->'dailyEarnings' end,
        'days',case when l.status<>'historical' then (
          select jsonb_agg(jsonb_build_object(
            'date',d->'date','regularEarnings',d->'regularEarnings','overtimeEarnings',d->'overtimeEarnings',
            'actualMinutes',d->'actualMinutes','payableOvertimeMinutes',d->'payableOvertimeMinutes','siteId',d->'siteId','regularMinutes',d->'regularMinutes',
            'additionalMinutes',d->'additionalMinutes','approvedLeaveUnits',d->'approvedLeaveUnits','holiday',d->'holiday','status',d->'status','shiftType',d->'shiftType','attendanceSource',d->'attendanceSource'))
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

create or replace function public.monthly_salary_workbook(p_site uuid, p_month date, p_after uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_actor uuid := auth.uid();
begin
  perform payroll_private.require_access(v_actor,p_site,'reports');
  perform payroll_private.require_access(v_actor,p_site,'export');
  if p_month is null or extract(day from p_month)<>1
    or p_month>date_trunc('month',now() at time zone 'Asia/Dhaka')::date then
    raise exception 'Select the first day of a current or past month.';
  end if;
  if p_after is null then
    perform payroll_private.audit_event(p_site,v_actor,'payroll_export',null,jsonb_build_object('month',p_month,'kind','monthly_workbook'));
  end if;
  return coalesce((select jsonb_agg(to_jsonb(rows) order by rows.id) from (
    select l.id,e.id as employee_id,e.staff_type,e.employee_code,e.full_name,e.designation,l.status,l.net::text,l.paid::text,
      -- Pick accounting fields explicitly. Import evidence and payment identifiers stay private.
      jsonb_build_object('category',coalesce(l.calculation->>'sourceCategory',rates.category),
        'monthlyBasic',coalesce(l.calculation->>'monthlyBasic',rates.basic),
        'dailyRate',coalesce(l.calculation->>'dailyRate',rates.daily),
        'hourlyRate',coalesce(l.calculation->>'hourlyRate',rates.hourly),
        'overtimeRate',coalesce(l.calculation->>'overtimeRate',rates.overtime),
        'workingDays',l.calculation->'workingDays','overtimeHours',l.calculation->'overtimeHours',
        'advance',coalesce(l.calculation->>'advance',case when l.status in ('approved','partially_paid','paid') then
          (select coalesce(sum(r.amount),0)::text from payroll_private.repayments r where r.liability_id=l.id) end),
        'basic',l.calculation->'basic','regular',l.calculation->'regular',
        'overtime',l.calculation->'overtime','allowances',l.calculation->'allowances',
        'deductions',l.calculation->'deductions','food',l.calculation->'food',
        'mobile',l.calculation->'mobile','other',l.calculation->'other',
        'gross',l.calculation->'gross','totalHours',l.calculation->'totalHours',
        'dailyEarnings',l.calculation->'dailyEarnings',
        'issues',case when l.status='draft' then l.calculation->'issues' end,
        'days',(select jsonb_agg(jsonb_build_object('date',d->'date','actualMinutes',d->'actualMinutes',
          'regularEarnings',d->'regularEarnings','overtimeEarnings',d->'overtimeEarnings','status',d->'status',
          'shiftType',d->'shiftType','attendanceSource',d->'attendanceSource','approvedLeaveUnits',d->'approvedLeaveUnits','holiday',d->'holiday','payableOvertimeMinutes',d->'payableOvertimeMinutes',
          'allowances',(select jsonb_agg(jsonb_build_object('id',a->'id','amount',a->'amount'))
            from jsonb_array_elements(case when jsonb_typeof(d->'allowances')='array' then d->'allowances' else '[]' end) a)) order by d->>'date')
          from jsonb_array_elements(case when jsonb_typeof(l.calculation->'days')='array' and l.status<>'historical' then l.calculation->'days' else '[]'::jsonb end) d)) as calculation
    from payroll_private.liabilities l join public.employees e on e.id=l.employee_id
    left join lateral (
      select case when count(distinct s.category)=1 then min(s.category) end category,
        case when count(distinct s.monthly_basic)=1 then min(s.monthly_basic)::text end basic,
        case when count(distinct v.daily)=1 then min(v.daily)::text end daily,
        case when count(distinct v.hourly)=1 then min(v.hourly)::text end hourly,
        case when count(s.overtime_rate)=count(*) and count(distinct s.overtime_rate)=1 then min(s.overtime_rate)::text end overtime
      from payroll_private.structures s
      cross join lateral (select coalesce(s.daily_rate,round(s.monthly_basic::numeric/s.salary_days)) daily,
        coalesce(s.hourly_rate,round(s.monthly_basic::numeric*60/s.monthly_minutes)) hourly) v
      where s.employee_id=l.employee_id and s.id::text in (
        select d->>'salaryVersionId' from jsonb_array_elements(
          case when jsonb_typeof(l.calculation->'days')='array' and l.status<>'historical'
            then l.calculation->'days' else '[]' end) d
      )
    ) rates on true
    where l.month=p_month and l.site_id=p_site and (p_after is null or l.id>p_after)
      and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'reports')
      and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'export')
    order by l.id limit 100
  ) rows),'[]'::jsonb);
end $$;


-- Keep the correction workflow and its permissions. An overnight correction must
-- stay inside the work date's Night Shift window and use a real past instant.
create function public.validate_night_shift_correction() returns trigger
language plpgsql security definer set search_path='' as $$
declare policy jsonb; schedule int[]; elapsed int;
begin
  if new.remove or not exists(select from public.attendance_records r
    join public.attendance_batches b on b.id=r.batch_id
    where r.employee_id=new.employee_id and r.work_date=new.work_date and r.site_id=new.site_id
      and r.status<>'rejected' and b.shift_type='night') then return new; end if;
  select coalesce((select v.policy from public.site_policy_versions v where v.site_id=new.site_id and v.effective_from<=new.work_date
     order by v.effective_from desc,v.created_at desc,v.id limit 1),s.policy) into policy
  from public.sites s where s.id=new.site_id;
  schedule := payroll_private.night_shift_schedule(policy);
  elapsed := floor(extract(epoch from ((new.proposed_time at time zone 'Asia/Dhaka')-new.work_date::timestamp))/60)::int;
  if new.proposed_time>now() or schedule is null or elapsed not between schedule[1]-30
      and least(schedule[1]-30+1440,schedule[1]+coalesce((policy->>'maxDailyMinutes')::int,720)+schedule[3]-schedule[2]) then
    raise exception 'Use a past time within the selected work date’s Night Shift.';
  end if;
  return new;
end $$;
create trigger validate_night_shift_correction before insert on public.attendance_corrections
for each row execute function public.validate_night_shift_correction();
revoke all on function public.validate_night_shift_correction() from public,anon,authenticated,service_role;

commit;

-- Keep access checks on the same authenticated identity and work location as the existing RLS.
create or replace function public.has_department(p_actor uuid,p_department text) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce(nullif(btrim(p_department),'') is not null and (
    public.has_role(p_actor,'developer') or exists(
      select from public.account_access a where a.user_id=p_actor and a.status='active'
        and p_department=any(a.modules)
        and (public.has_role(p_actor,'admin') or public.has_role(p_actor,'manager'))
    )
  ),false);
$$;

-- An INSERT with RETURNING checks SELECT policy before the location is visible to
-- the stable access lookup. Evaluate roles and department from the candidate row.
alter policy sites_read on public.sites using (
  public.has_role(auth.uid(),'developer')
  or (department='site_office' and public.can_manage_construction_sites())
  or public.can_access_site(id)
);

create or replace function payroll_private.can_manage_employee_payment(p_actor uuid,p_site uuid) returns boolean
language sql stable set search_path='' as $$
  select public.has_work_location(p_actor,p_site) and (
    public.has_role(p_actor,'developer') or exists(
      select from payroll_private.employee_payment_access where user_id=p_actor and site_id=p_site
    )
  );
$$;

-- Centralize grant editing while keeping each grant type independent.
-- A null argument leaves that section unchanged; an empty array removes payroll access.
create function public.manage_work_location_permissions(
  p_site uuid,p_user uuid,p_payroll text[] default null,p_payment boolean default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  previous_payroll payroll_private.capability[];
  next_payroll payroll_private.capability[];
  previous_payment boolean;
  next_payment boolean;
  has_scope boolean;
begin
  if not public.has_role(actor,'developer') or not public.has_work_location(actor,p_site) then
    raise exception 'Developer access to this work location is required.' using errcode='42501';
  end if;
  if p_user is null or not exists(select from public.account_access where user_id=p_user) then
    raise exception 'Choose a staff account.';
  end if;
  if exists(select from public.user_roles where user_id=p_user and role='developer') then
    raise exception 'Developer access is automatic.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_site::text||':'||p_user::text,1467));
  has_scope := public.has_work_location(p_user,p_site);
  select coalesce(array_agg(g.capability order by g.capability),'{}') into previous_payroll
    from payroll_private.grants g where g.site_id=p_site and g.user_id=p_user;
  select exists(select from payroll_private.employee_payment_access where site_id=p_site and user_id=p_user)
    into previous_payment;
  next_payroll:=previous_payroll;
  next_payment:=coalesce(p_payment,previous_payment);
  if p_payroll is not null then
    if array_position(p_payroll,null) is not null or not p_payroll <@
      array(select c::text from unnest(enum_range(null::payroll_private.capability)) c) then
      raise exception 'Choose valid payroll permissions.';
    end if;
    select coalesce(array_agg(distinct c order by c),'{}') into next_payroll
      from unnest(p_payroll::payroll_private.capability[]) c;
    if cardinality(next_payroll)>0 and not ('view' = any(next_payroll)) then
      raise exception 'Payroll actions require View payroll.';
    end if;
  end if;
  if not has_scope and (not next_payroll <@ previous_payroll or (next_payment and not previous_payment)) then
    raise exception 'Give this person department and work location access first.' using errcode='42501';
  end if;
  if next_payroll is distinct from previous_payroll then
    delete from payroll_private.grants g
      where g.site_id=p_site and g.user_id=p_user and not (g.capability=any(next_payroll));
    insert into payroll_private.grants(site_id,user_id,capability,granted_by)
      select p_site,p_user,c,actor from unnest(next_payroll) c on conflict do nothing;
    perform payroll_private.audit_event(p_site,actor,'location_payroll_access_changed',p_user,
      jsonb_build_object('before',previous_payroll,'after',next_payroll));
  end if;
  if next_payment is distinct from previous_payment then
    if next_payment then
      insert into payroll_private.employee_payment_access(site_id,user_id) values(p_site,p_user) on conflict do nothing;
    else
      delete from payroll_private.employee_payment_access where site_id=p_site and user_id=p_user;
    end if;
    insert into public.audit_logs(actor_id,action,subject_id,details)
      values(actor,'employee_payment_access_changed',p_user,jsonb_build_object('siteId',p_site,'enabled',next_payment));
  end if;
  return jsonb_build_object('workLocationAccess',has_scope,'payroll',next_payroll,'payment',next_payment);
end $$;
revoke all on function public.manage_work_location_permissions(uuid,uuid,text[],boolean) from public,anon,authenticated,service_role;
grant execute on function public.manage_work_location_permissions(uuid,uuid,text[],boolean) to authenticated;

-- Match existing Head Office protection for operations that affect payroll inputs.
create function payroll_private.require_open_attendance_month(p_worker uuid,p_day date) returns void
language plpgsql set search_path='' as $$
declare period date := date_trunc('month',p_day)::date;
begin
  perform payroll_private.lock_month(p_worker,period);
  if exists(select from payroll_private.liabilities l where l.employee_id=p_worker
    and l.month=period and l.status not in ('draft','historical')) then
    raise exception 'Finalized payroll protects this attendance period.';
  end if;
end $$;
revoke all on function payroll_private.require_open_attendance_month(uuid,date) from public,anon,authenticated,service_role;

create or replace function public.review_exception(_batch_id uuid,_approve boolean) returns void
language plpgsql security definer set search_path='' as $$
declare b public.attendance_batches; affected uuid;
begin
  if not public.can_manage_construction_sites() then
    raise exception 'Site Office admin access required.' using errcode='42501';
  end if;
  select * into b from public.attendance_batches where id=_batch_id for update;
  if not found or not public.can_access_site(b.site_id)
    or not exists(select from public.sites s where s.id=b.site_id and s.department='site_office') then
    raise exception 'Site Office access required.' using errcode='42501';
  end if;
  if b.exception_status is distinct from 'pending' or _approve is null then
    raise exception 'This request must be pending and have a decision.';
  end if;
  if b.submitted_by=auth.uid() then
    raise exception 'You cannot decide your own exception request.';
  end if;
  if _approve and not b.gps_verified then
    raise exception 'Site Office attendance requires verified GPS.';
  end if;
  if _approve then
    for affected in select distinct employee_id from public.attendance_records
      where batch_id=_batch_id and status='pending' order by employee_id loop
      perform payroll_private.require_open_attendance_month(affected,b.work_date);
    end loop;
  end if;
  update public.attendance_batches set exception_status=case when _approve then 'approved' else 'rejected' end,
    exception_reviewed_by=auth.uid(),exception_reviewed_at=now() where id=_batch_id;
  update public.attendance_records set status=case when _approve then 'confirmed' else 'rejected' end
    where batch_id=_batch_id and status='pending';
  insert into public.audit_logs(actor_id,action,subject_id)
    values(auth.uid(),case when _approve then 'attendance_exception_approved' else 'attendance_exception_rejected' end,_batch_id);
end $$;

create function public.guard_attendance_decision() returns trigger
language plpgsql security definer set search_path='' as $$
declare period date;
begin
  if tg_table_name='attendance_corrections' then
    if new.status='approved' then
      perform payroll_private.require_open_attendance_month(old.employee_id,old.work_date);
    end if;
  elsif tg_table_name='leave_requests' then
    if (new.start_date,new.end_date,new.leave_type,new.reason,new.half_day)
      is distinct from (old.start_date,old.end_date,old.leave_type,old.reason,old.half_day) then
      raise exception 'Create a new leave request to change its details.';
    end if;
    if new.status is distinct from old.status and (old.status='approved' or new.status='approved') then
      for period in select d::date from generate_series(date_trunc('month',old.start_date),
        date_trunc('month',old.end_date),interval '1 month') d order by d loop
        perform payroll_private.require_open_attendance_month(old.employee_id,period);
      end loop;
    end if;
  elsif exists(select from public.sites s where s.id=new.site_id and s.department='site_office') then
    if not exists(select from payroll_private.historical_attendance h where h.employee_id=new.employee_id
      and h.site_id=new.site_id and h.work_date=new.work_date)
      and not exists(select from payroll_private.day_sites(new.employee_id,new.work_date,new.work_date) d
        where d.day_site=new.site_id and not d.collision) then
      raise exception 'The employee does not belong to this location on the selected date.' using errcode='42501';
    end if;
    perform payroll_private.require_open_attendance_month(new.employee_id,new.work_date);
  end if;
  return new;
end $$;
revoke all on function public.guard_attendance_decision() from public,anon,authenticated,service_role;
create trigger corrections_guard_payroll before update on public.attendance_corrections
  for each row execute function public.guard_attendance_decision();
create trigger leave_guard_payroll before update on public.leave_requests
  for each row execute function public.guard_attendance_decision();
create trigger overtime_guard_site_payroll before insert or update on public.overtime_approvals
  for each row execute function public.guard_attendance_decision();


-- Keep corrections on the actual dated work location, including after a transfer.
create or replace function public.correction_row_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    new.requested_by:=auth.uid();
    new.requested_at:=now();
    new.status:='pending';
    new.reviewed_by:=null;
    new.reviewed_at:=null;
    if new.work_date > (now() at time zone 'Asia/Dhaka')::date then
      raise exception 'A correction cannot be for a future date.';
    end if;
    select r.recorded_at into new.original_time from public.attendance_records r
      where r.employee_id=new.employee_id and r.site_id=new.site_id
        and r.work_date=new.work_date and r.event=new.event and r.status='confirmed';
    if not public.can_access_site(new.site_id) or (new.original_time is null and not exists(
      select from payroll_private.day_sites(new.employee_id,new.work_date,new.work_date) d
      where d.day_site=new.site_id and not d.collision
    )) then
      raise exception 'Choose the employee’s work location on the correction date.' using errcode='42501';
    end if;
  else
    if old.status<>'pending' or new.status not in ('approved','rejected') then
      raise exception 'Review a pending correction with an approval or rejection.';
    end if;
    new.employee_id:=old.employee_id; new.site_id:=old.site_id; new.work_date:=old.work_date;
    new.event:=old.event; new.original_time:=old.original_time; new.proposed_time:=old.proposed_time;
    new.remove:=old.remove; new.reason:=old.reason; new.requested_by:=old.requested_by;
    new.requested_at:=old.requested_at; new.reviewed_by:=auth.uid(); new.reviewed_at:=now();
  end if;
  return new;
end $$;

-- Idempotent retries remain confined to the original actor and location.
CREATE OR REPLACE FUNCTION public.submit_attendance(_client_ref uuid,_site_id uuid,_team_id uuid,_mode text,_event text,_employee_ids uuid[],_lat double precision,_lng double precision,_accuracy double precision,_photo_paths text[],_gps_age_s integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.sites; existing public.attendance_batches; b_id uuid; now_ts timestamptz := now(); local_ts timestamp := now() AT TIME ZONE 'Asia/Dhaka'; d date; t time; dist double precision; inside boolean; p text; e record; skipped jsonb := '[]'::jsonb; n int := 0; reason text; win int; open_t time; mi boolean; mo boolean; ai boolean; fo boolean;
BEGIN
 d := local_ts::date; t := local_ts::time;
 IF auth.uid() IS NULL OR NOT public.can_access_site(_site_id) THEN RAISE EXCEPTION 'You are not allowed to record attendance for this site.'; END IF;
 IF _client_ref IS NULL OR _mode NOT IN ('team','custom','individual','qr') OR _event NOT IN ('morning_in','morning_out','afternoon_in','final_out') THEN RAISE EXCEPTION 'Invalid attendance request.'; END IF;
 IF coalesce(array_length(_employee_ids,1),0) = 0 THEN RAISE EXCEPTION 'Select at least one worker.'; END IF;
 IF array_length(_employee_ids,1) > 500 THEN RAISE EXCEPTION 'Too many workers in one submission.'; END IF;
 IF _mode = 'qr' AND array_length(_employee_ids,1) <> 1 THEN RAISE EXCEPTION 'A QR scan records one worker at a time.'; END IF;
 SELECT * INTO existing FROM public.attendance_batches WHERE client_ref=_client_ref;
 IF FOUND THEN
  IF existing.submitted_by <> auth.uid() OR existing.site_id <> _site_id THEN RAISE EXCEPTION 'Invalid attendance request.'; END IF;
  RETURN jsonb_build_object('batch_id',existing.id,'recorded',(SELECT count(*) FROM public.attendance_records r WHERE r.batch_id=existing.id),'skipped','[]'::jsonb,'gps_verified',existing.gps_verified,'distance_m',existing.distance_m,'duplicate',true);
 END IF;
 SELECT * INTO s FROM public.sites WHERE id=_site_id;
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
 open_t := CASE _event WHEN 'morning_in' THEN coalesce(s.policy->>'morningOpen','06:30')::time WHEN 'afternoon_in' THEN coalesce(s.policy->>'afternoonOpen','13:30')::time ELSE NULL END;
 IF open_t IS NOT NULL AND t < open_t THEN RAISE EXCEPTION 'This check-in opens at %.', to_char(open_t,'HH24:MI'); END IF;
 win := coalesce((s.policy->>'photoWindowMin')::int, 15);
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
 INSERT INTO public.attendance_batches(client_ref,site_id,team_id,mode,event,work_date,submitted_by,submitted_at,latitude,longitude,accuracy_m,distance_m,gps_verified,exception_reason,exception_status)
  VALUES(_client_ref,_site_id,_team_id,_mode,_event,d,auth.uid(),now_ts,_lat,_lng,_accuracy,dist,true,NULL,NULL) RETURNING id INTO b_id;
 IF _mode <> 'qr' THEN
  INSERT INTO public.attendance_photos(batch_id,site_id,storage_path,bytes)
   SELECT b_id,_site_id,o.name,nullif(o.metadata->>'size','')::int FROM storage.objects o WHERE o.bucket_id='attendance-photos' AND o.name=ANY(_photo_paths);
 END IF;
 FOR e IN SELECT u.id AS req_id, em.id AS emp_id, em.site_id, em.status FROM (SELECT DISTINCT x AS id FROM unnest(_employee_ids) x) u LEFT JOIN public.employees em ON em.id=u.id ORDER BY u.id LOOP
  reason := NULL;
  IF e.emp_id IS NULL OR e.site_id <> _site_id THEN reason := 'Not assigned to this site';
  ELSIF e.status <> 'active' THEN reason := 'Not an active worker';
  ELSE
   PERFORM pg_advisory_xact_lock(hashtextextended(e.emp_id::text||d::text,0));
   SELECT coalesce(bool_or(r.event='morning_in'),false),coalesce(bool_or(r.event='morning_out'),false),coalesce(bool_or(r.event='afternoon_in'),false),coalesce(bool_or(r.event='final_out'),false) INTO mi,mo,ai,fo FROM public.attendance_records r WHERE r.employee_id=e.emp_id AND r.work_date=d AND r.status<>'rejected';
   reason := CASE _event
    WHEN 'morning_in' THEN CASE WHEN mi OR mo OR ai OR fo THEN 'Already has attendance today' END
    WHEN 'morning_out' THEN CASE WHEN NOT mi THEN 'Not checked in this morning' WHEN mo OR ai OR fo THEN 'Already checked out' END
    WHEN 'afternoon_in' THEN CASE WHEN ai OR fo THEN 'Already recorded' END
    ELSE CASE WHEN fo THEN 'Already checked out' WHEN NOT (ai OR (mi AND NOT mo)) THEN 'Not currently checked in' END END;
  END IF;
  IF reason IS NULL THEN
   INSERT INTO public.attendance_records(batch_id,employee_id,site_id,work_date,event,recorded_at,recorded_by,status) VALUES(b_id,e.emp_id,_site_id,d,_event,now_ts,auth.uid(),'confirmed');
   n := n+1;
  ELSE skipped := skipped || jsonb_build_object('employee_id',e.req_id,'reason',reason); END IF;
 END LOOP;
 IF n = 0 THEN RAISE EXCEPTION 'No workers could be recorded: %.', coalesce(skipped->0->>'reason','none selected'); END IF;
 INSERT INTO public.audit_logs(actor_id,action,subject_id,details) VALUES(auth.uid(),'attendance_submitted',b_id,jsonb_build_object('site',_site_id,'team',_team_id,'event',_event,'mode',_mode,'recorded',n,'skipped',jsonb_array_length(skipped),'distance_m',round(dist),'accuracy_m',round(_accuracy)));
 RETURN jsonb_build_object('batch_id',b_id,'recorded',n,'skipped',skipped,'gps_verified',true,'distance_m',dist,'duplicate',false,'recorded_at',extract(epoch FROM now_ts)::bigint);
END $$;

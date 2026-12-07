ALTER TABLE public.attendance_batches DROP CONSTRAINT attendance_batches_mode_check;
ALTER TABLE public.attendance_batches ADD CONSTRAINT attendance_batches_mode_check CHECK (mode IN ('team','custom','individual','qr'));

DROP FUNCTION public.submit_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],text);

CREATE FUNCTION public.submit_attendance(_client_ref uuid,_site_id uuid,_team_id uuid,_mode text,_event text,_employee_ids uuid[],_lat double precision,_lng double precision,_accuracy double precision,_photo_paths text[],_gps_age_s integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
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
  IF existing.submitted_by <> auth.uid() THEN RAISE EXCEPTION 'Invalid attendance request.'; END IF;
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
REVOKE EXECUTE ON FUNCTION public.submit_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.submit_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer) TO authenticated,service_role;
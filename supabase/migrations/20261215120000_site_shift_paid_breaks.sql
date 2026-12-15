begin;

-- The flag is versioned in the site's policy JSON. Existing versions without a
-- paid flag keep their original schedule and four-event workflow.
create function payroll_private.site_break_is_paid(policy jsonb, shift text)
returns boolean language sql immutable set search_path='' as $$
  select coalesce((policy->(case when shift='night' then 'nightBreakPaid' else 'dayBreakPaid' end))='true'::jsonb,false)
$$;
revoke all on function payroll_private.site_break_is_paid(jsonb,text) from public,anon,authenticated,service_role;

create or replace function payroll_private.night_shift_schedule(p jsonb) returns int[]
language plpgsql immutable set search_path='' as $$
declare v jsonb := p->'nightShift'; mins int[]; i int;
begin
  if v is null then
    return array[1200,1440,1500,case when p->'nightBreakPaid'='true'::jsonb then 1680 else 1740 end];
  end if;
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

create or replace function payroll_private.site_shift_work_minutes(p jsonb, policy jsonb, shift text, break_minutes int)
returns int[] language plpgsql immutable set search_path='' as $$
declare
  schedule int[]; t int[] := array[]::int[]; n int; i int; a int; z int;
  elapsed int := 0; gaps int := 0; regular int := 0; additional int; overtime int := 0;
  enrolled_start int; enrolled_end int; previous_end int; threshold int; floor_ot int;
  extra_break int; reduce_by int; known_break int;
  paid boolean := payroll_private.site_break_is_paid(policy,shift);
  paid_gap int := 0; paid_window int := 0;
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
  if paid and t[1] is not null and t[2] is null and t[3] is null and t[4] is not null then
    t[2] := t[4]; t[4] := null;
  end if;
  if t[1] is null and t[3] is null then return null; end if;
  for i in 1..5 by 2 loop
    a := t[i]; z := t[i+1];
    if a is null and z is null then continue; end if;
    if a is null or z is null or z<=a or a<previous_end then return null; end if;
    enrolled_start := coalesce(enrolled_start,a); enrolled_end := z;
    gaps := gaps + coalesce(a-previous_end,0);
    if paid and previous_end is not null then
      paid_gap := paid_gap + greatest(0,least(a,schedule[3])-greatest(previous_end,schedule[2]));
    end if;
    previous_end := z; elapsed := elapsed+z-a;
    if paid then
      regular := regular + greatest(0,least(z,schedule[4])-greatest(a,schedule[1]));
    else
      regular := regular + greatest(0,least(z,schedule[2])-greatest(a,schedule[1]))
        + greatest(0,least(z,schedule[4])-greatest(a,schedule[3]));
    end if;
    if z>threshold then overtime := overtime+greatest(0,z-greatest(a,floor_ot)); end if;
    if not paid and policy->'workedBreakOvertime'='true'::jsonb then
      overtime := overtime+greatest(0,least(z,schedule[3])-greatest(a,schedule[2]));
    end if;
  end loop;
  if enrolled_end-enrolled_start>1440 then return null; end if;
  if paid then
    paid_window := greatest(0,least(enrolled_end,schedule[3])-greatest(enrolled_start,schedule[2]));
    elapsed := elapsed+paid_gap; regular := regular+paid_gap;
  end if;
  additional := elapsed-regular-overtime;
  extra_break := greatest(coalesce(break_minutes,0)-(gaps-paid_gap+paid_window),0);
  if additional<0 or extra_break>=elapsed then return null; end if;
  if break_minutes is not null or (t[2] is not null and t[3] is not null) then
    known_break := greatest(greatest(coalesce(t[3]-t[2],0),0),coalesce(break_minutes,0));
  end if;
  -- Gaps between shift pairs are already excluded. Deduct additional unpaid time once.
  reduce_by := least(regular,extra_break); regular := regular-reduce_by; extra_break := extra_break-reduce_by;
  reduce_by := least(additional,extra_break);
  return array[regular,additional-reduce_by,overtime-(extra_break-reduce_by),enrolled_end,enrolled_start,known_break];
end $$;
-- On dates before the first stored policy, never apply a later paid-break change.
create function payroll_private.without_future_paid_breaks(policy jsonb)
returns jsonb language sql immutable set search_path='' as $$
  select case when payroll_private.site_break_is_paid(policy,'night')
    then policy-'nightShift'-'nightBreakPaid'-'dayBreakPaid'
    else policy-'nightBreakPaid'-'dayBreakPaid' end
$$;
revoke all on function payroll_private.without_future_paid_breaks(jsonb)
  from public,anon,authenticated,service_role;

-- Keep all permission, approval, location and overlap checks in the existing entry points.
do $upgrade$
declare original text; revised text;
begin
  original := pg_get_functiondef('public.historical_attendance_request(uuid,date,text,jsonb,boolean)'::regprocedure);
  revised := replace(original, $$      if explicit_shift then
        if row_data.shift_type='night' then$$, $$      if explicit_shift then
        if payroll_private.site_break_is_paid(policy,row_data.shift_type) then
          if row_data.shift_type='night' then
            regular_limit := (payroll_private.night_shift_schedule(policy))[4]-(payroll_private.night_shift_schedule(policy))[1];
          else
            regular_limit := extract(epoch from (coalesce(policy->>'regularEnd','17:00')::time-
              coalesce(policy->>'morningStart','07:00')::time))::int/60;
          end if;
        elsif row_data.shift_type='night' then$$);
  if revised=original then raise exception 'Unexpected historical regular-hours validation.'; end if;
  original := revised;
  revised := replace(original,
    $$elsif explicit_shift and workbook_parts[6] is null$$,
    $$elsif explicit_shift and not payroll_private.site_break_is_paid(policy,row_data.shift_type)
          and workbook_parts[6] is null$$);
  if revised=original then raise exception 'Unexpected historical break validation.'; end if;
  original := revised;
  revised := replace(original,
    $$select p.policy from public.site_policy_versions p where p.site_id=s.id$$,
    $$select case when p.effective_from>row_data.work_date then payroll_private.without_future_paid_breaks(p.policy) else p.policy end as policy
        from public.site_policy_versions p where p.site_id=s.id$$);
  if revised=original then raise exception 'Unexpected historical policy lookup.'; end if;
  execute revised;

  original := pg_get_functiondef('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)'::regprocedure);
  revised := replace(original, $$p.policy-'normalRateOvertime'$$,
    $$payroll_private.without_future_paid_breaks(p.policy)-'normalRateOvertime'$$);
  if revised=original then raise exception 'Unexpected payroll policy lookup.'; end if;
  execute revised;

  original := pg_get_functiondef('public.submit_site_shift_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer,text,date)'::regprocedure);
  revised := replace(original, $$s.policy-'nightShift'$$, $$s.policy-'nightShift'-'nightBreakPaid'$$);
  if revised=original then raise exception 'Unexpected live fallback policy.'; end if;
  original := revised;
  revised := replace(original, $$+prior_schedule[3]-prior_schedule[2]$$,
    $$+case when payroll_private.site_break_is_paid(prior_policy,'night') then 0 else prior_schedule[3]-prior_schedule[2] end$$);
  if revised=original then raise exception 'Unexpected prior night closing window.'; end if;
  original := revised;
  revised := replace(original, $$+schedule[3]-schedule[2]$$,
    $$+case when payroll_private.site_break_is_paid(policy,'night') then 0 else schedule[3]-schedule[2] end$$);
  if revised=original then raise exception 'Unexpected current night closing window.'; end if;
  original := revised;
  revised := replace(original, $$else schedule[3] end;$$,
    $$else case when payroll_private.site_break_is_paid(policy,'night') then schedule[1] else schedule[3] end end;$$);
  if revised=original then raise exception 'Unexpected live checkout window.'; end if;
  execute revised;

  original := pg_get_functiondef('payroll_private.adjacent_shift_overlap(uuid,date,timestamptz,timestamptz)'::regprocedure);
  revised := replace(original, $$+n.schedule[3]-n.schedule[2]$$,
    $$+case when payroll_private.site_break_is_paid(p.policy,'night') then 0 else n.schedule[3]-n.schedule[2] end$$);
  if revised=original then raise exception 'Unexpected overlap closing window.'; end if;
  execute revised;
end $upgrade$;

notify pgrst,'reload schema';
commit;

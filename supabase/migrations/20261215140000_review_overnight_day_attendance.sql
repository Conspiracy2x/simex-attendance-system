begin;

create or replace function payroll_private.site_shift_work_minutes(p jsonb, policy jsonb, shift text, break_minutes int)
returns int[] language plpgsql immutable set search_path='' as $$
declare
  schedule int[]; t int[] := array[]::int[]; n int; i int; a int; z int;
  elapsed int := 0; gaps int := 0; regular int := 0; additional int; overtime int := 0;
  enrolled_start int; enrolled_end int; previous_end int; threshold int; floor_ot int;
  extra_break int; reduce_by int; known_break int;
  paid boolean := payroll_private.site_break_is_paid(policy,shift);
  paid_gap int := 0; paid_window int := 0;
  last_checkout int;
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
  if (paid or (shift='day' and t[4]<t[1]))
    and t[1] is not null and t[2] is null and t[3] is null and t[4] is not null then
    t[2] := t[4]; t[4] := null;
  end if;
  -- A Day Shift may extend overnight, but only its final checkout rolls over.
  if shift='day' then
    last_checkout := case when t[6] is not null then 6 when t[4] is not null then 4 else 2 end;
    if t[last_checkout]<t[last_checkout-1] then t[last_checkout] := t[last_checkout]+1440; end if;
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
  if enrolled_end-enrolled_start>1440
    or (shift='day' and enrolled_end>=1440 and regular=0) then return null; end if;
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
CREATE OR REPLACE FUNCTION public.historical_attendance_request(p_site uuid, p_month date, p_action text, p_rows jsonb DEFAULT '[]'::jsonb, p_overtime_reviewed boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid := auth.uid(); last_day date; row_data record; result jsonb := '[]';
  reason text; duplicate boolean; inserted integer := 0;
  manual boolean := p_action in ('manual_check','manual_save','manual_roster');
  today date := (now() at time zone 'Asia/Dhaka')::date;
  punch_minutes int; local_now timestamp := now() at time zone 'Asia/Dhaka';
  minute_now int := extract(hour from local_now)::int*60+extract(minute from local_now)::int;
  policy jsonb; amount_parts integer[]; workbook_parts integer[];
  stored_punches jsonb; workbook_issue text;
  work jsonb; supplied_special boolean; recorded_method boolean; explicit_shift boolean; regular_limit int; scheduled_break_start int; scheduled_break_end int; timestamp_start timestamptz; timestamp_end timestamptz; actual_break int;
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
      perform pg_advisory_xact_lock(hashtextextended(row_data.worker::text,12904));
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
    work := payroll_private.employee_work_policy(p_site,row_data.worker,row_data.work_date);
    recorded_method := coalesce(work->>'method'='recorded',false);
    supplied_special := coalesce(work->>'method' in ('fixed','recorded'),false)
      and (manual or row_data.import_mode is not distinct from 'use_hours')
      and (row_data.regular is not null or row_data.additional is not null or row_data.overtime is not null);
    timestamp_start := null; timestamp_end := null; actual_break := row_data.break_minutes;
    if row_data.punches is not null or explicit_shift then
      select coalesce(v.policy,s.policy) into policy from public.sites s
      left join lateral (select case when p.effective_from>row_data.work_date then payroll_private.without_future_paid_breaks(p.policy) else p.policy end as policy
        from public.site_policy_versions p where p.site_id=s.id
        order by (p.effective_from<=row_data.work_date) desc,
          case when p.effective_from<=row_data.work_date then p.effective_from end desc,
          p.effective_from,p.created_at desc,p.id limit 1) v on true
      where s.id=p_site;
      policy := payroll_private.apply_employee_shift_policy(policy,work,coalesce(row_data.shift_type,'day'));
      if recorded_method then policy := jsonb_set(policy,'{maxDailyMinutes}','1440'); end if;
      if explicit_shift then
        if payroll_private.site_break_is_paid(policy,row_data.shift_type) then
          if row_data.shift_type='night' then
            regular_limit := (payroll_private.night_shift_schedule(policy))[4]-(payroll_private.night_shift_schedule(policy))[1];
          else
            regular_limit := extract(epoch from (coalesce(policy->>'regularEnd','17:00')::time-
              coalesce(policy->>'morningStart','07:00')::time))::int/60;
          end if;
        elsif row_data.shift_type='night' then
          regular_limit := (payroll_private.night_shift_schedule(policy))[2]-(payroll_private.night_shift_schedule(policy))[1]
            +(payroll_private.night_shift_schedule(policy))[4]-(payroll_private.night_shift_schedule(policy))[3];
        else
          regular_limit := extract(epoch from (coalesce(policy->>'morningEnd','12:00')::time-coalesce(policy->>'morningStart','07:00')::time
            + (coalesce(policy->>'regularEnd','17:00')::time-coalesce(policy->>'afternoonStart','14:00')::time)))::int/60;
        end if;
      end if;
    end if;
    if recorded_method then regular_limit := 1440; end if;
    if row_data.punches is not null then
      if manual and not explicit_shift and not recorded_method then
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
        elsif explicit_shift and not payroll_private.site_break_is_paid(policy,row_data.shift_type)
          and workbook_parts[6] is null
          and workbook_parts[5]<scheduled_break_end and workbook_parts[4]>scheduled_break_start then
          workbook_issue := 'Enter the actual break duration, including zero if the whole scheduled break was worked.';
        elsif row_data.work_date+workbook_parts[4]/1440>=today
          and (row_data.work_date+workbook_parts[4]/1440>today or workbook_parts[4]%1440>minute_now) then
          workbook_issue := 'This overnight shift has not finished yet in Bangladesh.';
        elsif row_data.shift_type='day' and workbook_parts[4]>=1440
          and not manual and row_data.exception_reason='' then
          workbook_issue := 'Day Shift checkout is on the following day. Confirm a reviewed policy exception.';
        elsif row_data.exception_reason='' and workbook_parts[1]+workbook_parts[2]+workbook_parts[3]>
          coalesce((policy->>'maxDailyMinutes')::int,720) then
          workbook_issue := 'The working time exceeds the maximum allowed by this date’s attendance policy.';
        elsif (supplied_special or row_data.exception_reason<>'')
          and coalesce(row_data.regular,0)::bigint+coalesce(row_data.additional,0)+coalesce(row_data.overtime,0)
            >workbook_parts[1]+workbook_parts[2]+workbook_parts[3] then
          workbook_issue := 'The recorded payable hours exceed the attendance span.';
        elsif not supplied_special and row_data.exception_reason='' and
          ((row_data.total_minutes is not null and row_data.total_minutes<>workbook_parts[1]+workbook_parts[2]+workbook_parts[3])
          or ((row_data.regular is not null or row_data.additional is not null or row_data.overtime is not null)
            and (coalesce(row_data.regular,0)::bigint+coalesce(row_data.additional,0)+coalesce(row_data.overtime,0)
              <> workbook_parts[1]+workbook_parts[2]+workbook_parts[3]))) then
          workbook_issue := 'The supplied working hours do not match the shift times after the unpaid break. Review the row.';
        elsif row_data.import_mode='use_hours' and row_data.exception_reason<>''
          and row_data.regular is null and row_data.additional is null and row_data.overtime is null
          and row_data.total_minutes is not null and row_data.total_minutes<>workbook_parts[1]+workbook_parts[2]+workbook_parts[3] then
          workbook_issue := 'Break down the supplied total into regular, additional or overtime hours before confirming this exception.';
        elsif not supplied_special and row_data.import_mode is not null and row_data.exception_reason='' and
          ((row_data.regular is not null and row_data.regular<>workbook_parts[1])
            or (row_data.additional is not null and row_data.additional<>workbook_parts[2])
            or (row_data.overtime is not null and row_data.overtime<>workbook_parts[3])) then
          workbook_issue := 'The supplied breakdown differs from this date’s shift policy. Review the row or confirm a supplied-hours exception.';
        elsif not recorded_method and row_data.exception_reason='' and row_data.overtime>workbook_parts[3] then
          workbook_issue := 'The supplied overtime exceeds the time eligible under this date’s attendance policy.';
        else
          if row_data.import_mode='calculate' or (row_data.regular is null and row_data.additional is null and row_data.overtime is null) then
            row_data.regular := case when recorded_method then workbook_parts[1]+workbook_parts[2]+workbook_parts[3] else workbook_parts[1] end;
            row_data.additional := case when recorded_method then 0 else workbook_parts[2] end;
            row_data.overtime := case when recorded_method then 0 else workbook_parts[3] end;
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
    elsif not manual and row_data.total_minutes is not null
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
    elsif payroll_private.adjacent_shift_overlap(row_data.worker,row_data.work_date,timestamp_start,timestamp_end) then
      reason := 'Recorded time overlaps another work date. Review both shifts before saving.';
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
end $function$;

notify pgrst,'reload schema';
commit;

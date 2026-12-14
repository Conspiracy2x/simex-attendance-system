begin;

-- Interpret workbook clock times on the shift's start date. One midnight rollover is permitted.
-- Count the gap between pairs towards the specified total unpaid break.
create function payroll_private.workbook_shift_minutes(p jsonb, policy jsonb, break_minutes int)
returns int[] language plpgsql immutable set search_path='' as $$
declare
  first_in int; first_out int; second_in int; second_out int; ended int;
  gap int; extra_break int; worked int; already_classified int;
  first_start int; first_end int; second_start int; second_end int; threshold int; overtime_floor int;
  part int[]; regular int := 0; additional int; overtime int := 0;
begin
  if jsonb_typeof(p) is distinct from 'object' or break_minutes not between 0 and 1439 then return null; end if;
  if exists(select from jsonb_each(p) x where x.key not in ('mi','mo','ai','fo')
    or (x.value<>'null'::jsonb and (jsonb_typeof(x.value)<>'number' or x.value::text !~ '^[0-9]{1,4}$'))) then
    return null;
  end if;
  first_in := (p->>'mi')::int; first_out := (p->>'mo')::int;
  second_in := (p->>'ai')::int; second_out := (p->>'fo')::int;
  if (first_in is null)<>(first_out is null) or (second_in is null)<>(second_out is null)
    or (first_in is null and second_in is null) or first_in=first_out or second_in=second_out
    or greatest(first_in,first_out,second_in,second_out)>1439 then return null; end if;
  if first_out<first_in then first_out := first_out+1440; end if;
  if second_in<first_out then second_in := second_in+1440; end if;
  if second_out<second_in then second_out := second_out+1440; end if;
  if second_out<second_in then second_out := second_out+1440; end if;
  ended := coalesce(second_out,first_out);
  if second_in<first_out or ended-coalesce(first_in,second_in)>1440 then return null; end if;
  gap := coalesce(second_in-first_out,0);
  worked := ended-coalesce(first_in,second_in)-gap;
  extra_break := greatest(coalesce(break_minutes,0)-gap,0);
  if worked<=extra_break then return null; end if;

  first_start := extract(epoch from coalesce(policy->>'morningStart','07:00')::time)::int/60;
  first_end := extract(epoch from coalesce(policy->>'morningEnd','12:00')::time)::int/60;
  second_start := extract(epoch from coalesce(policy->>'afternoonStart','14:00')::time)::int/60;
  second_end := extract(epoch from coalesce(policy->>'regularEnd','17:00')::time)::int/60;
  threshold := extract(epoch from coalesce(policy->>'overtimeThreshold','17:30')::time)::int/60;
  overtime_floor := greatest(second_end,
    case when policy->>'overtimeMethod'='from_regular_end' then second_end else threshold end);
  foreach part slice 1 in array array[[first_in,first_out],[second_in,second_out]] loop
    if part[1] is not null then
      regular := regular + greatest(0,least(part[2],first_end)-greatest(part[1],first_start))
        + greatest(0,least(part[2],second_end)-greatest(part[1],second_start));
      if part[2]>threshold then
        overtime := overtime+greatest(0,part[2]-greatest(part[1],overtime_floor));
      end if;
    end if;
  end loop;
  additional := worked-regular-overtime;
  if additional<0 then return null; end if;
  -- A workbook break without its own punch pair is deducted from regular work first.
  already_classified := least(regular,extra_break);
  regular := regular-already_classified;
  extra_break := extra_break-already_classified;
  already_classified := least(additional,extra_break);
  return array[regular,additional-already_classified,overtime-(extra_break-already_classified),ended];
end $$;
revoke all on function payroll_private.workbook_shift_minutes(jsonb,jsonb,int) from public,anon,authenticated,service_role;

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
    if row_data.punches is not null then
      select coalesce(v.policy,s.policy) into policy from public.sites s
      left join lateral (select p.policy from public.site_policy_versions p where p.site_id=s.id
        order by (p.effective_from<=row_data.work_date) desc,
          case when p.effective_from<=row_data.work_date then p.effective_from end desc,
          p.effective_from,p.created_at desc,p.id limit 1) v on true
      where s.id=p_site;
      if manual then
        amount_parts := payroll_private.manual_work_minutes(row_data.punches,policy);
        punch_minutes := coalesce(amount_parts[1]+amount_parts[2]+amount_parts[3],-1);
      else
        punch_minutes := null;
        workbook_parts := payroll_private.workbook_shift_minutes(row_data.punches,policy,row_data.break_minutes);
        if workbook_parts is null then
          workbook_issue := 'Review the shift times and break. Use complete shift pairs within a 24-hour span.';
        elsif row_data.work_date+workbook_parts[4]/1440>=today
          and (row_data.work_date+workbook_parts[4]/1440>today or workbook_parts[4]%1440>minute_now) then
          workbook_issue := 'This overnight shift has not finished yet in Bangladesh.';
        elsif workbook_parts[1]+workbook_parts[2]+workbook_parts[3]>
          coalesce((policy->>'maxDailyMinutes')::int,720) then
          workbook_issue := 'The working time exceeds the maximum allowed by this date’s attendance policy.';
        elsif (row_data.total_minutes is not null and row_data.total_minutes<>workbook_parts[1]+workbook_parts[2]+workbook_parts[3])
          or ((row_data.regular is not null or row_data.additional is not null or row_data.overtime is not null)
            and (coalesce(row_data.regular,0)::bigint+coalesce(row_data.additional,0)+coalesce(row_data.overtime,0)
              <> workbook_parts[1]+workbook_parts[2]+workbook_parts[3])) then
          workbook_issue := 'The supplied working hours do not match the shift times after the unpaid break. Review the row.';
        elsif row_data.overtime>workbook_parts[3] then
          workbook_issue := 'The supplied overtime exceeds the time eligible under this date’s attendance policy.';
        else
          if row_data.regular is null and row_data.additional is null and row_data.overtime is null then
            row_data.regular := workbook_parts[1];
            row_data.additional := workbook_parts[2];
            row_data.overtime := workbook_parts[3];
          else
            row_data.regular := coalesce(row_data.regular,0);
            row_data.additional := coalesce(row_data.additional,0);
            row_data.overtime := coalesce(row_data.overtime,0);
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
    elsif manual and row_data.work_date=today and (row_data.status='absent'
        or (row_data.status in ('present','half_day') and (row_data.punches is null
          or exists(select from jsonb_each_text(row_data.punches) t where t.value ~ '^[0-9]{1,4}$'
            and t.value::int>minute_now)))) then
      reason := 'For today, use completed shift times or approved leave. Record absence after the day ends.';
    elsif workbook_issue is not null then
      reason := workbook_issue;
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
        case when manual then 'manual' else 'excel' end,stored_punches,row_data.remarks);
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
          'overtimeMinutes',row_data.overtime,'punches',stored_punches) end));
    elsif p_action='check' then result := result || jsonb_build_array(reason); end if;
  end loop;
  if p_action='check' then return result; end if;
  perform payroll_private.audit_event(p_site,actor,case when manual then 'manual_attendance_recorded' else 'historical_attendance_import' end,null,
    jsonb_build_object('month',p_month,'rows',inserted,'overtimeReviewed',reviewed));
  return jsonb_build_object('saved',inserted);
end $$;

commit;

begin;

-- Keep the existing scoped read and export APIs. Show a transferred salary only at its owning location.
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
            'additionalMinutes',d->'additionalMinutes','approvedLeaveUnits',d->'approvedLeaveUnits','holiday',d->'holiday','status',d->'status','attendanceSource',d->'attendanceSource'))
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
          'attendanceSource',d->'attendanceSource','approvedLeaveUnits',d->'approvedLeaveUnits','holiday',d->'holiday','payableOvertimeMinutes',d->'payableOvertimeMinutes',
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


-- Older callers can keep reading the original seven fields. Match identity only for authorized historical rows.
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
    jsonb_build_object('code',employee.employee_code,'name',employee.full_name,'staffType',employee.staff_type,'designation',employee.designation))),'[]'::jsonb)
 INTO result FROM days JOIN public.employees employee ON employee.id=days.employee_id;
 RETURN result;
END $$;

commit;

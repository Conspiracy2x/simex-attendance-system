begin;

-- Add saved register values to the existing export-scoped projection.
-- This does not change existing liabilities, scope checks, or grants.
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
        'effectiveOvertimeRate',coalesce(l.calculation->>'overtimeRate',snapshot_rates.overtime),
        'workingDays',l.calculation->'workingDays','overtimeHours',l.calculation->'overtimeHours',
        'advance',coalesce(l.calculation->>'advance',case when l.status in ('approved','partially_paid','paid') then
          (select coalesce(sum(r.amount),0)::text from payroll_private.repayments r where r.liability_id=l.id) end),
        'basic',l.calculation->'basic','regular',l.calculation->'regular',
        'overtime',l.calculation->'overtime','allowances',l.calculation->'allowances',
        'deductions',l.calculation->'deductions','food',l.calculation->'food',
        'mobile',l.calculation->'mobile','other',l.calculation->'other',
        'gross',l.calculation->'gross','totalHours',l.calculation->'totalHours',
        'dailyEarnings',l.calculation->'dailyEarnings',
        'dailyHours',case when l.status='historical' then l.calculation->'dailyHours' end,
        'issues',case when l.status='draft' then l.calculation->'issues' end,
        'days',(select jsonb_agg(jsonb_build_object('date',d->'date','actualMinutes',d->'actualMinutes',
          'regularMinutes',d->'regularMinutes','additionalMinutes',d->'additionalMinutes',
          'regularPayableMinutes',d->'regularPayableMinutes',
          'eligibleOvertimeMinutes',d->'eligibleOvertimeMinutes','payableMinutes',d->'payableMinutes',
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
    left join lateral (
      select case when count(*)=count(d->>'effectiveOvertimeRate')
        and count(distinct d->>'effectiveOvertimeRate')=1
        then min(d->>'effectiveOvertimeRate') end overtime
      from jsonb_array_elements(
        case when jsonb_typeof(l.calculation->'days')='array' and l.status<>'historical'
          then l.calculation->'days' else '[]' end
      ) d
    ) snapshot_rates on true
    where l.month=p_month and l.site_id=p_site and (p_after is null or l.id>p_after)
      and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'reports')
      and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'export')
    order by l.id limit 100
  ) rows),'[]'::jsonb);
end $$;

notify pgrst,'reload schema';
commit;

-- Return approved, imported and draft payroll snapshots under existing report/export grants.
create function public.monthly_salary_workbook(p_site uuid, p_month date, p_after uuid default null)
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
    select l.id,e.employee_code,e.full_name,e.designation,l.status,l.net::text,l.paid::text,
      -- Pick accounting fields explicitly. Import evidence and payment identifiers stay private.
      jsonb_build_object('basic',l.calculation->'basic','regular',l.calculation->'regular',
        'overtime',l.calculation->'overtime','allowances',l.calculation->'allowances',
        'deductions',l.calculation->'deductions','food',l.calculation->'food',
        'mobile',l.calculation->'mobile','other',l.calculation->'other',
        'gross',l.calculation->'gross','totalHours',l.calculation->'totalHours',
        'dailyEarnings',l.calculation->'dailyEarnings',
        'issues',case when l.status='draft' then l.calculation->'issues' end,
        'days',(select jsonb_agg(jsonb_build_object('date',d->'date','actualMinutes',d->'actualMinutes',
          'regularEarnings',d->'regularEarnings','overtimeEarnings',d->'overtimeEarnings','status',d->'status',
          'attendanceSource',d->'attendanceSource') order by d->>'date')
          from jsonb_array_elements(case when jsonb_typeof(l.calculation->'days')='array' and l.status<>'historical' then l.calculation->'days' else '[]'::jsonb end) d)) as calculation
    from payroll_private.liabilities l join public.employees e on e.id=l.employee_id
    where l.month=p_month and l.site_id=p_site and (p_after is null or l.id>p_after)
      and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'reports')
      and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'export')
    order by l.id limit 100
  ) rows),'[]'::jsonb);
end $$;
revoke all on function public.monthly_salary_workbook(uuid,date,uuid) from public,anon,authenticated,service_role;
grant execute on function public.monthly_salary_workbook(uuid,date,uuid) to authenticated;

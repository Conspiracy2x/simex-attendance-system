begin;

create function public.payroll_review_register(
  p_site uuid, p_month date, p_offset integer default 0,
  p_search text default '', p_team uuid default null, p_category text default null,
  p_summary boolean default false
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
begin
  perform payroll_private.require_access(v_actor,p_site,'view');
  if p_month is null or extract(day from p_month)<>1 then
    raise exception 'Select a payroll month.';
  end if;
  if p_summary then
    return (
      select jsonb_build_object(
        'gross',sum((l.calculation->>'gross')::numeric)::text,
        'deductions',sum((l.calculation->>'deductions')::numeric)::text,
        'net',sum(l.net)::text)
      from payroll_private.liabilities l
      where l.month=p_month and (l.site_id=p_site or p_site=any(l.scope_sites))
        and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'view')
    );
  end if;
  return jsonb_build_object('workers',coalesce((
    select jsonb_agg(to_jsonb(r) || jsonb_build_object('structure',s.value,'figures',f.value)
      order by r.full_name,r.id)
    from (
      select * from payroll_private.roster(v_actor,p_site,p_month,p_team,nullif(p_category,''),left(coalesce(p_search,''),100))
      order by full_name,id limit 100 offset greatest(0,least(coalesce(p_offset,0),100000))
    ) r
    left join lateral (
      select jsonb_build_object(
        'id',s.id,'category',s.category,'method',s.method,'custom_basis',s.custom_basis,
        'effective_from',s.effective_from,'monthly_basic',s.monthly_basic::text,
        'monthly_minutes',s.monthly_minutes,'salary_days',s.salary_days,
        'standard_daily_minutes',s.daily_minutes,'hourly_rate',s.hourly_rate::text,
        'daily_rate',s.daily_rate::text,'overtime_rate',s.overtime_rate::text,'allowances',s.allowances
      ) value
      from payroll_private.structures s where s.employee_id=r.id and s.site_id=p_site
        and s.effective_from<(p_month+interval '1 month')::date
      order by s.effective_from desc limit 1
    ) s on true
    left join lateral (
      select jsonb_build_object(
        'issues',jsonb_array_length(case when jsonb_typeof(c->'issues')='array' then c->'issues' else '[]' end),
        'monthlyBasic',c->>'monthlyBasic','basic',c->>'basic','regular',coalesce(c->>'regular',c->>'basic'),'overtime',c->>'overtime',
        'allowances',c->>'allowances','deductions',c->>'deductions','gross',c->>'gross',
        'advance',coalesce(c->>'advance',case when l.status in ('approved','partially_paid','paid') then (
          select coalesce(sum(rp.amount),0)::text from payroll_private.repayments rp
          where rp.liability_id=l.id) end),
        'food',coalesce(c->>'food',days.food),'mobile',coalesce(c->>'mobile',days.mobile),
        'other',coalesce(c->>'other',days.other),'recorded',days.recorded,'present',days.present,
        'absent',days.absent,'leave',days.leave,'regularMinutes',days.regular,
        'additionalMinutes',days.additional,'overtimeMinutes',days.overtime,
        'payableOvertimeMinutes',days.payable
      ) value from payroll_private.liabilities l
      cross join lateral (select l.calculation c) payload
      left join lateral (
        select count(*) filter(where d->>'status' in ('present','complete','half_day','absent','leave') or d->>'attendanceSource' is not null) recorded,
          count(*) filter(where d->>'status' in ('present','complete','half_day')) present,
          count(*) filter(where d->>'status'='absent') absent,
          count(*) filter(where d->>'status'='leave' or coalesce((d->>'approvedLeaveUnits')::integer,0)>0) leave,
          sum((d->>'regularMinutes')::integer) regular, sum((d->>'additionalMinutes')::integer) additional,
          sum((d->>'eligibleOvertimeMinutes')::integer) overtime, sum((d->>'payableOvertimeMinutes')::integer) payable,
          (select sum((a->>'amount')::numeric)::text from jsonb_array_elements(c->'days') day
            cross join lateral jsonb_array_elements(day->'allowances') a where lower(a->>'id')='food') food,
          (select sum((a->>'amount')::numeric)::text from jsonb_array_elements(c->'days') day
            cross join lateral jsonb_array_elements(day->'allowances') a where lower(a->>'id')='mobile') mobile,
          (select sum((a->>'amount')::numeric)::text from jsonb_array_elements(c->'days') day
            cross join lateral jsonb_array_elements(day->'allowances') a where lower(a->>'id') not in ('food','mobile')) other
        from jsonb_array_elements(case when jsonb_typeof(c->'days')='array' then c->'days' else '[]' end) d
        having count(*)>0
      ) days on true
      where l.id=r.liability_id and payroll_private.can_scope(v_actor,l.site_id,l.scope_sites,'view')
    ) f on true
  ),'[]'));
end $$;

create function public.payroll_import_reviewed_rows(p_site uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  import_mode text := p_payload->>'mode';
  source_hash text := p_payload->>'fingerprint';
  input_rows jsonb := p_payload->'rows';
  period date := (p_payload->>'month')::date;
  target_period date;
  row_item jsonb;
  row_num integer;
  row_hash text;
  previous jsonb;
  result jsonb := '[]';
  failure text;
begin
  perform payroll_private.require_access(v_actor,p_site,'import');
  if import_mode is null or import_mode not in ('structures','historical')
    or source_hash is null or source_hash !~ '^[0-9a-f]{64}$'
    or p_payload->>'reviewed' is distinct from 'true'
    or jsonb_typeof(input_rows) is distinct from 'array'
    or jsonb_array_length(input_rows) not between 1 and 50 then
    raise exception 'Confirm 1 to 50 reviewed salary rows.';
  end if;
  if import_mode='structures' then
    perform payroll_private.require_access(v_actor,p_site,'structures');
    target_period := date '0001-01-01';
  else
    if period is null or extract(day from period)<>1
      or (period+interval '1 month')::date>(now() at time zone 'Asia/Dhaka')::date then
      raise exception 'Historical payroll requires a closed month.';
    end if;
    target_period := period;
  end if;
  for row_item,row_num in
    select value,ordinality::integer from jsonb_array_elements(input_rows) with ordinality
    order by value->>'employeeId',ordinality
  loop
    row_hash := encode(sha256(convert_to(source_hash||':'||coalesce(row_item->>'employeeId',''),'UTF8')),'hex');
    perform pg_advisory_xact_lock(hashtextextended(p_site::text||':'||import_mode||':'||target_period||':'||row_hash,7631));
    select i.evidence->'rows'->0 into previous from payroll_private.imports i
      where i.site_id=p_site and i.fingerprint=row_hash and i.mode=import_mode and i.target=target_period;
    if found then
      result := result || jsonb_build_array(jsonb_build_object('index',row_num-1,
        'status',case when previous=row_item then 'already_saved' else 'failed' end,
        'reason',case when previous<>row_item then 'A different version of this row was already imported.' end));
      continue;
    end if;
    begin
      perform payroll_private.route(p_site,'import',p_payload || jsonb_build_object(
        'fingerprint',row_hash,'rows',jsonb_build_array(row_item)));
      result := result || jsonb_build_array(jsonb_build_object('index',row_num-1,'status','saved'));
    exception
      when unique_violation then
        result := result || jsonb_build_array(jsonb_build_object('index',row_num-1,'status','failed',
          'reason','A salary record or revision already exists for this employee and period.'));
      when data_exception or check_violation or not_null_violation or foreign_key_violation then
        result := result || jsonb_build_array(jsonb_build_object('index',row_num-1,'status','failed',
          'reason','Review this row’s effective date, employee assignment and salary values.'));
      when raise_exception then
        get stacked diagnostics failure = message_text;
        result := result || jsonb_build_array(jsonb_build_object('index',row_num-1,'status','failed',
          'reason',failure));
    end;
  end loop;
  return result;
end $$;

-- Return approved, imported and draft payroll snapshots under existing report/export grants.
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
    select l.id,e.employee_code,e.full_name,e.designation,l.status,l.net::text,l.paid::text,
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
          'attendanceSource',d->'attendanceSource','payableOvertimeMinutes',d->'payableOvertimeMinutes',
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

revoke all on function public.payroll_review_register(uuid,date,integer,text,uuid,text,boolean),
  public.payroll_import_reviewed_rows(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.payroll_review_register(uuid,date,integer,text,uuid,text,boolean),
  public.payroll_import_reviewed_rows(uuid,jsonb) to authenticated;
commit;

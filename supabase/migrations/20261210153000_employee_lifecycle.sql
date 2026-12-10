alter table public.employees drop constraint employees_status_check;
alter table public.employees add constraint employees_status_check
  check (status in ('active','inactive','archived'));

-- An old dangling assignment can be reviewed separately. New assignments must reference a worker.
alter table public.teams add constraint teams_supervisor_employee_fkey
  foreign key (supervisor_employee_id) references public.employees(id) not valid;
create index teams_supervisor_employee_idx on public.teams(supervisor_employee_id)
  where supervisor_employee_id is not null;
create index attendance_records_employee_history_idx on public.attendance_records(employee_id);
create index attendance_corrections_employee_history_idx on public.attendance_corrections(employee_id);
create index leave_requests_employee_history_idx on public.leave_requests(employee_id);

create function public.guard_employee_archive() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' or new.site_id is distinct from old.site_id then
    if exists (select from public.sites s where s.id=new.site_id and s.status='archived') then
      raise exception 'Choose a site that is not archived.';
    end if;
  end if;
  if tg_op='INSERT' then
    if new.status='archived' then
      raise exception 'Add the employee before archiving them.' using errcode='42501';
    end if;
    return new;
  end if;
  if (old.status='archived' or new.status='archived') and not public.is_site_admin() then
    raise exception 'Only a site administrator can archive or restore an employee.' using errcode='42501';
  end if;
  if old.status='archived' and
    (new.status<>'active' or new.site_id<>old.site_id or new.team_id is distinct from old.team_id) then
    raise exception 'Restore this employee before editing or transferring them.';
  end if;
  return new;
end $$;
revoke all on function public.guard_employee_archive() from public, anon, authenticated, service_role;
create trigger employees_guard_archive before insert or update on public.employees
  for each row execute function public.guard_employee_archive();

-- Serialize a new live record with roster changes. The original attendance RPC still performs
-- all event, site, GPS, geofence and photo checks before it attempts an insert.
create function public.guard_active_attendance_employee() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.work_date <> (now() at time zone 'Asia/Dhaka')::date then
    return new;
  end if;
  perform 1 from public.employees e
    where e.id=new.employee_id and e.site_id=new.site_id and e.status='active' for share;
  if not found then raise exception 'This employee is no longer active at the selected site.'; end if;
  return new;
end $$;
revoke all on function public.guard_active_attendance_employee() from public, anon, authenticated, service_role;
create trigger attendance_records_active_employee before insert on public.attendance_records
  for each row execute function public.guard_active_attendance_employee();

create function payroll_private.employee_deletion_reason(worker uuid, selected_site uuid) returns text
language sql stable set search_path='' as $$
  with financial as (
    select l.site_id, l.scope_sites, l.status<>'draft' as finalized
      from payroll_private.liabilities l where l.employee_id=worker
    union all select s.site_id, '{}'::uuid[], false from payroll_private.structures s where s.employee_id=worker
    union all select a.site_id, '{}'::uuid[], false from payroll_private.adjustments a where a.employee_id=worker
    union all select a.site_id, '{}'::uuid[], false from payroll_private.advances a where a.employee_id=worker
    union all select r.site_id, '{}'::uuid[], false from payroll_private.historical_payroll_reference r where r.employee_id=worker
  )
  select case
    when exists (select from financial f where not payroll_private.can(auth.uid(),selected_site,'view')
      or not payroll_private.can_scope(auth.uid(),f.site_id,f.scope_sites,'view'))
      then 'This employee has protected records. Archive them, or ask an authorized administrator to review the records.'
    when exists (select from financial f where f.finalized)
      then 'This employee has finalized or imported payroll. Archive them to keep their salary and payment history.'
    when exists (select from financial)
      then 'This employee has salary or payroll records. Archive them to preserve the records.'
    when exists (select from public.attendance_records r where r.employee_id=worker)
      or exists (select from public.attendance_corrections c where c.employee_id=worker)
      or exists (select from payroll_private.historical_attendance h where h.employee_id=worker)
      or exists (select from public.leave_requests l where l.employee_id=worker)
      or exists (select from public.overtime_approvals o where o.employee_id=worker)
      then 'This employee has attendance, leave or overtime records. Archive them to preserve their history.'
    when exists (select from public.employee_transfers t where t.employee_id=worker)
      then 'This employee has transfer or team assignment history. Archive them to preserve it.'
    when exists (select from public.teams t where t.supervisor_employee_id=worker)
      then 'This employee supervises a team. Assign a different supervisor before deleting, or archive the employee.'
  end
$$;
revoke all on function payroll_private.employee_deletion_reason(uuid,uuid) from public, anon, authenticated, service_role;

revoke delete on public.employees from public, anon, authenticated, service_role;
create function public.manage_site_employees(
  p_site uuid, p_employee_ids uuid[], p_action text, p_confirmed boolean default false
) returns table(employee_id uuid, outcome text, message text)
language plpgsql security definer set search_path='' as $$
declare
  worker uuid;
  person public.employees%rowtype;
  reason text;
  target_status text;
  admin boolean := public.is_site_admin();
begin
  if auth.uid() is null or p_site is null or not public.can_access_site(p_site) then
    raise exception 'You cannot manage employees at this site.' using errcode='42501';
  end if;
  if p_action is null or p_action not in ('review_delete','delete','archive','activate','deactivate') then
    raise exception 'Choose an employee action.';
  end if;
  if p_action in ('review_delete','delete','archive') and not admin then
    raise exception 'Only site administrators can archive or delete employees.' using errcode='42501';
  end if;
  if p_action='delete' and p_confirmed is distinct from true then
    raise exception 'Confirm permanent deletion before continuing.';
  end if;
  if coalesce(cardinality(p_employee_ids),0) not between 1 and 500 or array_position(p_employee_ids,null) is not null then
    raise exception 'Select between 1 and 500 employees per request.';
  end if;

  for worker in select distinct u.id from unnest(p_employee_ids) u(id) order by u.id loop
    if p_action='review_delete' then
      select * into person from public.employees e where e.id=worker and e.site_id=p_site;
    else
      select * into person from public.employees e where e.id=worker and e.site_id=p_site for update;
    end if;
    employee_id := worker;
    outcome := 'blocked';
    message := null;
    if not found then
      message := 'This employee is no longer available at the selected site.';
    elsif p_action in ('review_delete','delete') then
      reason := payroll_private.employee_deletion_reason(worker,p_site);
      if reason is not null then
        message := reason;
      elsif p_action='review_delete' then
        outcome := 'eligible';
      else
        begin
          delete from public.employees e where e.id=worker;
          insert into public.audit_logs (actor_id,action,subject_id,details)
            values (auth.uid(),'employees_delete',worker,jsonb_build_object('site_id',p_site,'employee_code',person.employee_code));
          outcome := 'deleted';
        exception when foreign_key_violation then
          message := 'A related record prevents deletion. Archive the employee to keep their history.';
        end;
      end if;
    elsif person.status='archived' and p_action='deactivate' then
      message := 'This employee is archived. Restore them before changing their status.';
    elsif person.status='archived' and p_action='activate' and not admin then
      message := 'A site administrator must restore this archived employee.';
    else
      target_status := case p_action when 'archive' then 'archived' when 'deactivate' then 'inactive' else 'active' end;
      if person.status=target_status then
        outcome := 'unchanged';
      else
        update public.employees e set status=target_status where e.id=worker;
        outcome := target_status;
      end if;
    end if;
    return next;
  end loop;
end $$;
revoke all on function public.manage_site_employees(uuid,uuid[],text,boolean) from public, anon, service_role;
grant execute on function public.manage_site_employees(uuid,uuid[],text,boolean) to authenticated;

-- Retain archived workers in payroll months with historical work evidence.
create or replace function payroll_private.roster(actor uuid, site uuid, period date, team uuid, category_filter text, needle text)
returns table(id uuid,full_name text,employee_code text,designation text,team_id uuid,liability_id uuid,status text,revision integer,net text,paid text,category text)
language sql stable set search_path='' as $$
  with candidates as (
    select e.id from public.employees e where e.site_id=site and e.status='active'
    union
    select t.employee_id from public.employee_transfers t where t.from_site_id=site
      and t.from_site_id is distinct from t.to_site_id
      and (t.moved_at at time zone 'Asia/Dhaka')::date>=period
      and (t.moved_at at time zone 'Asia/Dhaka')::date<(period+interval '1 month')::date
    union
    select t.employee_id from public.employee_transfers t where t.from_site_id=site
      and (t.moved_at at time zone 'Asia/Dhaka')::date>=(period+interval '1 month')::date
      and not exists (select 1 from public.employee_transfers prior where prior.employee_id=t.employee_id
        and prior.from_site_id is distinct from prior.to_site_id and prior.moved_at<t.moved_at
        and (prior.moved_at at time zone 'Asia/Dhaka')::date>=period)
    union
    select r.employee_id from public.attendance_records r where r.site_id=site and r.work_date>=period
      and r.work_date<(period+interval '1 month')::date and r.status in ('confirmed','pending')
    union
    select c.employee_id from public.attendance_corrections c where c.site_id=site and c.work_date>=period
      and c.work_date<(period+interval '1 month')::date and c.status='approved'
    union
    select h.employee_id from payroll_private.historical_attendance h where h.site_id=site and h.work_date>=period
      and h.work_date<(period+interval '1 month')::date
    union
    select l.employee_id from payroll_private.liabilities l where l.month=period and (l.site_id=site or site=any(l.scope_sites))
      and payroll_private.can_scope(actor,l.site_id,l.scope_sites,'view')
  )
  select e.id,e.full_name,e.employee_code,e.designation,e.team_id,l.id,l.status,l.revision,
    l.net::text,l.paid::text,salary.category
  from candidates c join public.employees e on e.id=c.id
  left join payroll_private.liabilities l on l.employee_id=e.id and l.month=period and
    (l.site_id=site or site=any(l.scope_sites)) and payroll_private.can_scope(actor,l.site_id,l.scope_sites,'view')
  left join lateral (
    select s.category from payroll_private.structures s where s.site_id=site and s.employee_id=e.id
      and s.effective_from<(period+interval '1 month')::date order by s.effective_from desc limit 1
  ) salary on true
  where (e.joining_date is null or e.joining_date<(period+interval '1 month')::date or l.id is not null)
    and (team is null or e.team_id=team) and (category_filter is null or salary.category=category_filter)
    and (needle='' or strpos(lower(e.full_name),lower(needle))>0 or strpos(lower(e.employee_code),lower(needle))>0)
$$;

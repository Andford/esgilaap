-- =====================================================================
-- 0065 · Importar bajas, prospectos y lista de activas sin duplicar · eliminar grupos con reasignación
--  · import_people(p_company, p_kind, p_rows, p_deactivate_missing, p_dry):
--      p_kind = 'bajas'      → las que coinciden se dan de baja (fecha y motivo); las que no existen se crean ya dadas de baja.
--               'prospectos' → solo se crean las que no existen (si ya es alumna o prospecto, no se duplica; se completan datos vacíos).
--               'activas'    → las que coinciden quedan activas; las nuevas se crean; con p_deactivate_missing,
--                              las alumnas activas que NO vienen en la lista se dan de baja ("No aparece como activa en EVO").
--      Coincidencia: ID de EVO; si no hay, nombre (sin acentos ni mayúsculas) + teléfono o fecha de nacimiento;
--      si el nombre es único en la sucursal, también cuenta.
--      p_dry = true solo cuenta lo que pasaría (vista previa), no cambia nada.
--  · delete_class_group(p_class, p_target, p_reason): retira un grupo; sus alumnas (inscripciones del mes en curso
--    en adelante y planes vigentes) pasan al grupo destino. Nada se borra: el grupo queda retirado con quién y por qué.
-- =====================================================================
create or replace function app.norm_name(t text) returns text language sql immutable as $$
  select regexp_replace(trim(translate(lower(coalesce(t, '')), 'áéíóúüñàèìòùâêîôû.,', 'aeiouunaeiouaeiou  ')), '\s+', ' ', 'g') $$;
create or replace function app.norm_phone(t text) returns text language sql immutable as $$
  select right(regexp_replace(coalesce(t, ''), '\D', '', 'g'), 10) $$;

create or replace function public.import_people(p_company uuid, p_kind text, p_rows jsonb, p_deactivate_missing boolean default false, p_dry boolean default true)
returns jsonb language plpgsql security definer set search_path = public, app as $$
declare
  r jsonb; sid uuid; s public.students; n_match int := 0; n_new int := 0; n_baja int := 0; n_skip int := 0; n_react int := 0; n_missing int := 0;
  seen uuid[] := '{}'; nm text; ph text; bd date; dt date; lm date; who text := app.my_name(); samples jsonb := '[]';
begin
  if not (app.has_perm('students','configure',p_company) or app.has_perm('billing','edit',p_company)) then raise exception 'Sin permiso para importar alumnas'; end if;
  if p_kind not in ('bajas', 'prospectos', 'activas') then raise exception 'Tipo de importación no válido'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    nm := app.norm_name(r->>'name'); ph := app.norm_phone(r->>'phone');
    if nm = '' then continue; end if;
    bd := case when (r->>'birth') ~ '^\d{4}-\d{2}-\d{2}$' then (r->>'birth')::date end;
    dt := case when (r->>'date') ~ '^\d{4}-\d{2}-\d{2}$' then (r->>'date')::date end;
    sid := null;
    if coalesce(r->>'evo_id', '') <> '' then select id into sid from public.students where company_id = p_company and evo_id = r->>'evo_id'; end if;
    if sid is null then
      select id into sid from public.students x where x.company_id = p_company and app.norm_name(x.full_name) = nm
        and ((ph <> '' and (app.norm_phone(x.phone) = ph or app.norm_phone(x.guardian_phone) = ph)) or (bd is not null and x.birth_date = bd))
        order by x.is_active desc limit 1;
    end if;
    if sid is null and (select count(*) from public.students x where x.company_id = p_company and app.norm_name(x.full_name) = nm) = 1 then
      select id into sid from public.students x where x.company_id = p_company and app.norm_name(x.full_name) = nm;
    end if;
    if sid = any(seen) then n_skip := n_skip + 1; continue; end if;      -- repetida dentro del archivo

    if sid is not null then
      seen := seen || sid; n_match := n_match + 1;
      select * into s from public.students where id = sid;
      if p_kind = 'bajas' and s.is_active then
        n_baja := n_baja + 1;
        if jsonb_array_length(samples) < 15 then samples := samples || jsonb_build_object('name', s.full_name, 'action', 'baja'); end if;
        if not p_dry then
          lm := date_trunc('month', coalesce(dt, app.today_mx()))::date;
          update public.subscriptions set cancelled_at = now() where student_id = sid and cancelled_at is null and start_month > lm;
          update public.subscriptions set end_month = lm where student_id = sid and cancelled_at is null and (end_month is null or end_month > lm);
          update public.students set is_active = false, withdrawn_on = coalesce(dt, app.today_mx()),
            withdrawal_reason = coalesce(nullif(trim(r->>'reason'), ''), 'Baja registrada en EVO'), updated_at = now() where id = sid;
          insert into public.student_status_log (company_id, student_id, action, reason, note, last_month, author_name)
            values (p_company, sid, 'baja', coalesce(nullif(trim(r->>'reason'), ''), 'Baja registrada en EVO'), 'Importado de EVO', lm, who);
        end if;
      elsif p_kind = 'activas' and not s.is_active then
        n_react := n_react + 1;
        if jsonb_array_length(samples) < 15 then samples := samples || jsonb_build_object('name', s.full_name, 'action', 'reactivar'); end if;
        if not p_dry then
          update public.students set is_active = true, kind = 'alumna', withdrawn_on = null, withdrawal_reason = null, updated_at = now() where id = sid;
          insert into public.student_status_log (company_id, student_id, action, note, author_name) values (p_company, sid, 'reactivacion', 'Aparece activa en EVO', who);
        end if;
      end if;
      if not p_dry then   -- completar datos vacíos, sin pisar lo capturado
        update public.students set
          evo_id = coalesce(evo_id, nullif(r->>'evo_id', '')), phone = coalesce(phone, nullif(r->>'phone', '')), email = coalesce(email, nullif(r->>'email', '')),
          birth_date = coalesce(birth_date, bd), guardian_name = coalesce(guardian_name, nullif(r->>'guardian', '')), source = coalesce(source, nullif(r->>'source', ''))
        where id = sid and (evo_id is null or phone is null or email is null or birth_date is null or guardian_name is null or source is null)
          and not exists (select 1 from public.students o where o.company_id = p_company and o.evo_id = r->>'evo_id' and o.id <> sid);
      end if;
    else
      n_new := n_new + 1;
      if jsonb_array_length(samples) < 15 then samples := samples || jsonb_build_object('name', r->>'name', 'action', 'nueva'); end if;
      if not p_dry then
        insert into public.students (company_id, evo_id, full_name, phone, email, birth_date, guardian_name, source, kind, is_active,
            withdrawn_on, withdrawal_reason, enrolled_on, prospect_stage)
          values (p_company, nullif(r->>'evo_id', ''), trim(r->>'name'), nullif(r->>'phone', ''), nullif(r->>'email', ''), bd, nullif(r->>'guardian', ''),
            nullif(r->>'source', ''),
            case when p_kind = 'prospectos' then 'prospecto' else 'alumna' end,
            p_kind <> 'bajas',
            case when p_kind = 'bajas' then coalesce(dt, app.today_mx()) end,
            case when p_kind = 'bajas' then coalesce(nullif(trim(r->>'reason'), ''), 'Baja registrada en EVO') end,
            case when p_kind <> 'prospectos' then dt end,
            case when p_kind = 'prospectos' then 'nuevo' end)
          returning id into sid;
        seen := seen || sid;
      end if;
    end if;
  end loop;

  if p_kind = 'activas' and p_deactivate_missing then
    select count(*) into n_missing from public.students x where x.company_id = p_company and x.is_active and x.kind = 'alumna' and not (x.id = any(seen));
    if not p_dry then
      for s in select * from public.students x where x.company_id = p_company and x.is_active and x.kind = 'alumna' and not (x.id = any(seen)) loop
        update public.subscriptions set end_month = date_trunc('month', app.today_mx())::date
          where student_id = s.id and cancelled_at is null and (end_month is null or end_month > date_trunc('month', app.today_mx())::date);
        update public.students set is_active = false, withdrawn_on = app.today_mx(), withdrawal_reason = 'No aparece como activa en EVO', updated_at = now() where id = s.id;
        insert into public.student_status_log (company_id, student_id, action, reason, note, author_name)
          values (p_company, s.id, 'baja', 'No aparece como activa en EVO', 'Depuración con la lista de activas', who);
      end loop;
    end if;
  end if;
  return jsonb_build_object('coinciden', n_match, 'nuevas', n_new, 'bajas', n_baja, 'reactivadas', n_react, 'repetidas', n_skip, 'sin_lista', n_missing, 'ejemplos', samples,
    'activas_antes', (select count(*) from public.students where company_id = p_company and is_active and kind = 'alumna'));
end $$;
grant execute on function public.import_people(uuid, text, jsonb, boolean, boolean) to authenticated;

-- ---------------- Grupos: retirar y pasar a sus alumnas a otro ----------------
alter table public.class_groups add column if not exists deleted_at timestamptz;
alter table public.class_groups add column if not exists deleted_name text;
alter table public.class_groups add column if not exists delete_reason text;
drop view if exists public.class_groups_v;
create view public.class_groups_v with (security_invoker = true) as
  select c.*,
    ((split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int)
     - (split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int)) as detected_min,
    coalesce(duration_override_min,
      ((split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int)
       - (split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int))) as duration_min
  from public.class_groups c;
grant select on public.class_groups_v to authenticated;

create or replace function public.delete_class_group(p_class uuid, p_target uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, app as $$
declare c public.class_groups; t public.class_groups; m date := date_trunc('month', app.today_mx())::date; n_enr int := 0; n_sub int := 0; busy int;
begin
  select * into c from public.class_groups where id = p_class;
  if c.id is null then raise exception 'No existe el grupo'; end if;
  if not app.has_perm('students','configure',c.company_id) then raise exception 'Sin permiso para eliminar grupos'; end if;
  if c.deleted_at is not null then raise exception 'Ese grupo ya fue eliminado'; end if;
  if length(trim(coalesce(p_reason, ''))) < 2 then raise exception 'Escribe por qué se elimina el grupo'; end if;
  select count(distinct student_id) into busy from (
    select student_id from public.student_enrollments where class_id = p_class and month >= m
    union select sm.student_id from public.subscription_members sm join public.subscriptions s on s.id = sm.subscription_id
      where sm.class_id = p_class and s.cancelled_at is null and (s.end_month is null or s.end_month >= m)) x;
  if busy > 0 and p_target is null then raise exception 'El grupo tiene % alumna(s): elige a qué grupo pasarlas', busy; end if;
  if p_target is not null then
    select * into t from public.class_groups where id = p_target;
    if t.id is null or t.company_id <> c.company_id or t.deleted_at is not null or t.id = c.id then raise exception 'Grupo destino no válido'; end if;
    -- inscripciones del mes en curso en adelante (si ya estaba en el destino ese mes, se juntan los días)
    update public.student_enrollments d set weekdays = (select array_agg(distinct w order by w) from unnest(d.weekdays || e.weekdays) w)
      from public.student_enrollments e where e.class_id = p_class and e.month >= m and d.class_id = p_target and d.student_id = e.student_id and d.month = e.month;
    update public.student_enrollments e set class_id = p_target where e.class_id = p_class and e.month >= m
      and not exists (select 1 from public.student_enrollments d where d.class_id = p_target and d.student_id = e.student_id and d.month = e.month);
    get diagnostics n_enr = row_count;
    update public.subscription_members sm set class_id = p_target from public.subscriptions s
      where s.id = sm.subscription_id and sm.class_id = p_class and s.cancelled_at is null and (s.end_month is null or s.end_month >= m)
        and not exists (select 1 from public.subscription_members o where o.subscription_id = sm.subscription_id and o.student_id = sm.student_id and o.class_id = p_target);
    get diagnostics n_sub = row_count;
  end if;
  update public.class_groups set is_active = false, deleted_at = now(), deleted_name = app.my_name(), delete_reason = trim(p_reason) where id = p_class;
  return jsonb_build_object('alumnas', busy, 'inscripciones', n_enr, 'planes', n_sub);
end $$;
grant execute on function public.delete_class_group(uuid, uuid, text) to authenticated;

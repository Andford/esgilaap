-- =====================================================================
-- 0066 · Búsqueda de alumnas sin importar acentos ni el orden de las palabras (incluye bajas)
--  · search_students(p_q, p_company, p_limit): "lopez ana" encuentra "Ana Sofía López"; también por ID de EVO o teléfono.
--    Corre con los permisos de quien busca (RLS), así que cada quien solo ve las alumnas de sus sucursales.
-- =====================================================================
create or replace function public.search_students(p_q text, p_company uuid default null, p_limit int default 12)
returns table (id uuid, full_name text, evo_id text, is_active boolean, kind text, company_id uuid, family_id uuid, guardian_phone text, withdrawn_on date)
language sql stable security invoker set search_path = public, app as $$
  with q as (select app.norm_name(p_q) as t, regexp_replace(coalesce(p_q, ''), '\D', '', 'g') as digits)
  select s.id, s.full_name, s.evo_id, s.is_active, s.kind, s.company_id, s.family_id, s.guardian_phone, s.withdrawn_on
  from public.students s, q
  where (p_company is null or s.company_id = p_company) and q.t <> ''
    and ( s.evo_id = trim(p_q)
       or (length(q.digits) >= 7 and (app.norm_phone(s.phone) like '%' || q.digits || '%' or app.norm_phone(s.guardian_phone) like '%' || q.digits || '%'))
       or not exists (select 1 from unnest(string_to_array(q.t, ' ')) w where w <> '' and app.norm_name(s.full_name) not like '%' || w || '%') )
  order by s.is_active desc, (s.kind = 'alumna') desc, s.full_name
  limit least(coalesce(p_limit, 12), 50);
$$;
grant execute on function public.search_students(text, uuid, int) to authenticated;

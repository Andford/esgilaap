-- =====================================================================
-- 0064 · Anuncios y chats
--  · announcements: avisos internos para todo ESGILA o una sucursal. Se pueden fijar, poner fecha de fin
--    y pedir "Enterado". Nada se borra: se retiran con motivo.
--  · announcement_reads: quién lo leyó / dio enterado.
--  · chat_threads / chat_members / chat_messages: chats 1 a 1 y grupos entre usuarios de la app.
--    Los mensajes no se editan ni se borran.
--  Permisos: publicar = announcements·create (de esa sucursal; para "todas", director o permiso general);
--            retirar y ver quién leyó = announcements·edit o quien lo publicó. Chats: cualquier usuario activo.
-- =====================================================================

-- ¿El usuario pertenece a la sucursal? (director, expediente de empleado o algún permiso ahí)
create or replace function app.in_company(c uuid) returns boolean
language sql stable security definer set search_path = public, app as $$
  select app.is_director()
      or exists (select 1 from public.employees e where e.user_id = auth.uid() and e.company_id = c)
      or exists (select 1 from public.permission_grants g where g.user_id = auth.uid() and g.revoked_at is null and (g.company_id = c or g.company_id is null));
$$;
create or replace function app.is_active_user() returns boolean
language sql stable security definer set search_path = public, app as $$
  select exists (select 1 from public.app_users where id = auth.uid() and status = 'active');
$$;
create or replace function app.my_name() returns text
language sql stable security definer set search_path = public, app as $$
  select coalesce(nullif(full_name, ''), email) from public.app_users where id = auth.uid();
$$;

-- ---------------- Anuncios ----------------
create table if not exists public.announcements (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid references public.companies(id),          -- null = todas las sucursales
  title         text not null check (length(trim(title)) > 0),
  body          text not null default '',
  pinned        boolean not null default false,
  requires_ack  boolean not null default false,                -- pide "Enterado"
  ends_on       date,                                          -- deja de mostrarse después de esta fecha
  author_name   text,
  created_by    uuid references public.app_users(id) default auth.uid(),
  created_at    timestamptz not null default now(),
  cancelled_at  timestamptz,
  cancelled_name text,
  cancel_reason text
);
create index if not exists ann_created on public.announcements (created_at desc);

create table if not exists public.announcement_reads (
  announcement_id uuid not null references public.announcements(id),
  user_id         uuid not null references public.app_users(id) default auth.uid(),
  read_at         timestamptz not null default now(),
  acknowledged_at timestamptz,
  primary key (announcement_id, user_id)
);

create or replace function app.ann_manage(a uuid) returns boolean
language sql stable security definer set search_path = public, app as $$
  select exists (select 1 from public.announcements x where x.id = a
    and (x.created_by = auth.uid() or app.has_perm('announcements', 'edit', x.company_id)));
$$;

alter table public.announcements enable row level security;
alter table public.announcement_reads enable row level security;
drop policy if exists ann_sel on public.announcements; create policy ann_sel on public.announcements for select
  using (app.is_active_user() and (company_id is null or app.in_company(company_id) or created_by = auth.uid()));
drop policy if exists ann_ins on public.announcements; create policy ann_ins on public.announcements for insert
  with check (app.has_perm('announcements', 'create', company_id) and created_by = auth.uid());
drop policy if exists ann_upd on public.announcements; create policy ann_upd on public.announcements for update
  using (created_by = auth.uid() or app.has_perm('announcements', 'edit', company_id))
  with check (created_by = auth.uid() or app.has_perm('announcements', 'edit', company_id));
grant select, insert on public.announcements to authenticated;
grant update (pinned, ends_on, cancelled_at, cancel_reason) on public.announcements to authenticated;

drop policy if exists anr_sel on public.announcement_reads; create policy anr_sel on public.announcement_reads for select
  using (user_id = auth.uid() or app.ann_manage(announcement_id));
drop policy if exists anr_ins on public.announcement_reads; create policy anr_ins on public.announcement_reads for insert
  with check (user_id = auth.uid() and exists (select 1 from public.announcements a where a.id = announcement_id));
drop policy if exists anr_upd on public.announcement_reads; create policy anr_upd on public.announcement_reads for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert on public.announcement_reads to authenticated;
grant update (acknowledged_at) on public.announcement_reads to authenticated;

create or replace function app.guard_announcement() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'INSERT' then
    new.author_name := app.my_name(); new.cancelled_at := null; new.cancelled_name := null; new.cancel_reason := null;
    return new;
  end if;
  if old.cancelled_at is not null and new.cancelled_at is distinct from old.cancelled_at then raise exception 'El anuncio ya fue retirado'; end if;
  if (new.company_id, new.title, new.body, new.requires_ack, new.created_by, new.created_at, new.author_name)
     is distinct from (old.company_id, old.title, old.body, old.requires_ack, old.created_by, old.created_at, old.author_name) then
    raise exception 'Un anuncio publicado no se edita; retíralo y publica otro';
  end if;
  if new.cancelled_at is not null and old.cancelled_at is null then
    if coalesce(trim(new.cancel_reason), '') = '' then raise exception 'Escribe por qué se retira el anuncio'; end if;
    new.cancelled_at := now(); new.cancelled_name := app.my_name();
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_announcement on public.announcements;
create trigger trg_guard_announcement before insert or update on public.announcements for each row execute function app.guard_announcement();
drop trigger if exists aud_announcements on public.announcements;
create trigger aud_announcements after insert or update on public.announcements for each row execute function app.audit();

-- Quién lo leyó (con nombre) — solo para quien lo publicó o tiene permiso de editar anuncios.
create or replace function public.announcement_readers(p_id uuid)
returns table (user_id uuid, name text, read_at timestamptz, acknowledged_at timestamptz)
language plpgsql stable security definer set search_path = public, app as $$
begin
  if not app.ann_manage(p_id) then raise exception 'Sin permiso'; end if;
  return query select r.user_id, coalesce(nullif(u.full_name, ''), u.email), r.read_at, r.acknowledged_at
    from public.announcement_reads r join public.app_users u on u.id = r.user_id where r.announcement_id = p_id order by r.read_at;
end $$;
grant execute on function public.announcement_readers(uuid) to authenticated;

-- ---------------- Chats ----------------
create table if not exists public.chat_threads (
  id              uuid primary key default gen_random_uuid(),
  title           text,                                    -- solo grupos
  is_group        boolean not null default false,
  created_by      uuid references public.app_users(id) default auth.uid(),
  created_at      timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);
create table if not exists public.chat_members (
  thread_id    uuid not null references public.chat_threads(id),
  user_id      uuid not null references public.app_users(id),
  joined_at    timestamptz not null default now(),
  last_read_at timestamptz not null default now(),
  primary key (thread_id, user_id)
);
create index if not exists chm_user on public.chat_members (user_id);
create table if not exists public.chat_messages (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid not null references public.chat_threads(id),
  sender_id   uuid not null references public.app_users(id) default auth.uid(),
  sender_name text,
  body        text not null check (length(trim(body)) > 0 and length(body) <= 4000),
  created_at  timestamptz not null default now()
);
create index if not exists chmsg_thread on public.chat_messages (thread_id, created_at);

create or replace function app.chat_member(t uuid) returns boolean
language sql stable security definer set search_path = public, app as $$
  select exists (select 1 from public.chat_members where thread_id = t and user_id = auth.uid());
$$;

alter table public.chat_threads  enable row level security;
alter table public.chat_members  enable row level security;
alter table public.chat_messages enable row level security;
drop policy if exists cht_sel on public.chat_threads;  create policy cht_sel on public.chat_threads  for select using (app.chat_member(id));
drop policy if exists chm_sel on public.chat_members;  create policy chm_sel on public.chat_members  for select using (app.chat_member(thread_id));
drop policy if exists chm_upd on public.chat_members;  create policy chm_upd on public.chat_members  for update using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists chg_sel on public.chat_messages; create policy chg_sel on public.chat_messages for select using (app.chat_member(thread_id));
drop policy if exists chg_ins on public.chat_messages; create policy chg_ins on public.chat_messages for insert
  with check (sender_id = auth.uid() and app.is_active_user() and app.chat_member(thread_id));
grant select on public.chat_threads, public.chat_members to authenticated;
grant update (last_read_at) on public.chat_members to authenticated;
grant select, insert on public.chat_messages to authenticated;

create or replace function app.chat_on_message() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  new.sender_name := app.my_name(); new.created_at := clock_timestamp();
  update public.chat_threads set last_message_at = new.created_at where id = new.thread_id;
  update public.chat_members set last_read_at = new.created_at where thread_id = new.thread_id and user_id = new.sender_id;
  return new;
end $$;
drop trigger if exists trg_chat_on_message on public.chat_messages;
create trigger trg_chat_on_message before insert on public.chat_messages for each row execute function app.chat_on_message();

-- Directorio: usuarios activos con quien se puede chatear.
create or replace function public.chat_directory()
returns table (id uuid, name text, avatar_path text, role text)
language sql stable security definer set search_path = public, app as $$
  select u.id, coalesce(nullif(u.full_name, ''), u.email), u.avatar_path, u.role::text
  from public.app_users u where u.status = 'active' and u.id <> auth.uid() and app.is_active_user()
  order by 2;
$$;
grant execute on function public.chat_directory() to authenticated;

-- Abre (o crea) el chat 1 a 1 con otra persona.
create or replace function public.chat_open_direct(p_user uuid) returns uuid
language plpgsql security definer set search_path = public, app as $$
declare t uuid;
begin
  if not app.is_active_user() then raise exception 'Usuario no activo'; end if;
  if p_user = auth.uid() then raise exception 'No puedes chatear contigo'; end if;
  if not exists (select 1 from public.app_users where id = p_user and status = 'active') then raise exception 'Esa persona no tiene usuario activo'; end if;
  select th.id into t from public.chat_threads th
    where not th.is_group
      and exists (select 1 from public.chat_members m where m.thread_id = th.id and m.user_id = auth.uid())
      and exists (select 1 from public.chat_members m where m.thread_id = th.id and m.user_id = p_user)
    limit 1;
  if t is null then
    insert into public.chat_threads (is_group, created_by) values (false, auth.uid()) returning id into t;
    insert into public.chat_members (thread_id, user_id) values (t, auth.uid()), (t, p_user);
  end if;
  return t;
end $$;
grant execute on function public.chat_open_direct(uuid) to authenticated;

-- Grupo nuevo, o agregar gente a un grupo donde ya estás.
create or replace function public.chat_group(p_title text, p_users uuid[], p_thread uuid default null) returns uuid
language plpgsql security definer set search_path = public, app as $$
declare t uuid := p_thread;
begin
  if not app.is_active_user() then raise exception 'Usuario no activo'; end if;
  if t is null then
    if coalesce(trim(p_title), '') = '' then raise exception 'Ponle nombre al grupo'; end if;
    insert into public.chat_threads (title, is_group, created_by) values (trim(p_title), true, auth.uid()) returning id into t;
    insert into public.chat_members (thread_id, user_id) values (t, auth.uid());
  else
    if not app.chat_member(t) or not (select is_group from public.chat_threads where id = t) then raise exception 'Solo puedes agregar gente a un grupo donde estás'; end if;
  end if;
  insert into public.chat_members (thread_id, user_id)
    select t, u.id from public.app_users u where u.id = any(p_users) and u.status = 'active'
    on conflict do nothing;
  return t;
end $$;
grant execute on function public.chat_group(text, uuid[], uuid) to authenticated;

-- Mis chats con el último mensaje, los participantes y cuántos no he leído.
create or replace function public.chat_inbox()
returns table (thread_id uuid, title text, is_group boolean, last_message_at timestamptz, last_body text, last_sender text, unread int, members jsonb)
language sql stable security definer set search_path = public, app as $$
  select th.id, th.title, th.is_group, th.last_message_at,
    (select m.body from public.chat_messages m where m.thread_id = th.id order by m.created_at desc limit 1),
    (select m.sender_name from public.chat_messages m where m.thread_id = th.id order by m.created_at desc limit 1),
    (select count(*)::int from public.chat_messages m where m.thread_id = th.id and m.created_at > me.last_read_at and m.sender_id <> auth.uid()),
    (select jsonb_agg(jsonb_build_object('id', u.id, 'name', coalesce(nullif(u.full_name, ''), u.email), 'avatar_path', u.avatar_path) order by u.full_name)
       from public.chat_members cm join public.app_users u on u.id = cm.user_id where cm.thread_id = th.id and cm.user_id <> auth.uid())
  from public.chat_members me join public.chat_threads th on th.id = me.thread_id
  where me.user_id = auth.uid()
  order by th.last_message_at desc;
$$;
grant execute on function public.chat_inbox() to authenticated;

-- Tiempo real (si el proyecto tiene la publicación de Supabase Realtime).
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'chat_messages') then
      execute 'alter publication supabase_realtime add table public.chat_messages';
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'announcements') then
      execute 'alter publication supabase_realtime add table public.announcements';
    end if;
  end if;
end $$;

-- =====================================================================
-- 0063 · Conciliación bancaria
--  · bank_statements: cada estado de cuenta importado (CSV/Excel del banco).
--  · bank_movements: los depósitos del estado de cuenta. Se ligan a uno o varios cobros
--    (una transferencia = un cobro; un depósito de terminal = todos los cobros con tarjeta de ese día).
--  · bank_links: qué cobros (sale_payments) cubre cada depósito. Un cobro sólo se concilia una vez.
--  Nada se borra: un movimiento se marca "ignorado" (con nota) y un ligado se deshace con unlink.
-- =====================================================================
create table if not exists public.bank_statements (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id),
  account_name text not null,
  file_name    text,
  author_name  text,
  created_by   uuid references public.app_users(id) default auth.uid(),
  created_at   timestamptz not null default now()
);

create table if not exists public.bank_movements (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id),
  statement_id uuid references public.bank_statements(id),
  moved_on     date not null,
  description  text not null default '',
  reference    text not null default '',
  amount_cents bigint not null check (amount_cents > 0),
  kind         text not null default 'transferencia' check (kind in ('transferencia', 'tarjeta', 'otro')),
  terminal_id  uuid references public.card_terminals(id),
  status       text not null default 'pendiente' check (status in ('pendiente', 'conciliado', 'ignorado')),
  note         text,
  matched_name text,
  matched_by   uuid references public.app_users(id),
  matched_at   timestamptz,
  created_at   timestamptz not null default now(),
  unique (company_id, moved_on, amount_cents, description, reference)   -- reimportar el mismo archivo no duplica
);
create index if not exists bm_company_date on public.bank_movements (company_id, moved_on);

create table if not exists public.bank_links (
  movement_id     uuid not null references public.bank_movements(id),
  sale_payment_id uuid not null references public.sale_payments(id) unique,
  company_id      uuid not null references public.companies(id),
  created_by      uuid references public.app_users(id) default auth.uid(),
  created_at      timestamptz not null default now(),
  primary key (movement_id, sale_payment_id)
);

alter table public.bank_statements enable row level security;
alter table public.bank_movements  enable row level security;
alter table public.bank_links      enable row level security;
drop policy if exists bst_sel on public.bank_statements; create policy bst_sel on public.bank_statements for select using (app.can_cash(company_id));
drop policy if exists bst_ins on public.bank_statements; create policy bst_ins on public.bank_statements for insert with check (app.has_perm('cashbox','configure',company_id));
drop policy if exists bmv_sel on public.bank_movements;  create policy bmv_sel on public.bank_movements  for select using (app.can_cash(company_id));
drop policy if exists bmv_ins on public.bank_movements;  create policy bmv_ins on public.bank_movements  for insert with check (app.has_perm('cashbox','configure',company_id));
drop policy if exists bmv_upd on public.bank_movements;  create policy bmv_upd on public.bank_movements  for update
  using (app.has_perm('cashbox','configure',company_id)) with check (app.has_perm('cashbox','configure',company_id));
drop policy if exists bln_sel on public.bank_links;      create policy bln_sel on public.bank_links      for select using (app.can_cash(company_id));
grant select, insert on public.bank_statements to authenticated;
grant select, insert, update (kind, terminal_id, status, note) on public.bank_movements to authenticated;
grant select on public.bank_links to authenticated;

-- Los datos del banco no se editan: sólo clasificación, estado y nota.
create or replace function app.guard_bank_movement() returns trigger language plpgsql as $$
begin
  if (new.company_id, new.statement_id, new.moved_on, new.description, new.reference, new.amount_cents, new.created_at)
     is distinct from (old.company_id, old.statement_id, old.moved_on, old.description, old.reference, old.amount_cents, old.created_at) then
    raise exception 'Los datos del estado de cuenta no se pueden modificar';
  end if;
  if new.status = 'ignorado' and coalesce(trim(new.note), '') = '' then raise exception 'Escribe por qué se ignora el movimiento'; end if;
  return new;
end $$;
drop trigger if exists trg_guard_bank_movement on public.bank_movements;
create trigger trg_guard_bank_movement before update on public.bank_movements for each row execute function app.guard_bank_movement();
drop trigger if exists aud_bank_movements on public.bank_movements;
create trigger aud_bank_movements after insert or update on public.bank_movements for each row execute function app.audit();

-- Ligar un depósito con sus cobros (reemplaza lo que tuviera). Valida empresa y que el cobro no esté ya conciliado en otro depósito.
create or replace function public.bank_link(p_movement uuid, p_payments uuid[], p_note text default null) returns void
language plpgsql security definer set search_path = public, app as $$
declare m public.bank_movements; bad int;
begin
  select * into m from public.bank_movements where id = p_movement for update;
  if m.id is null then raise exception 'Movimiento no encontrado'; end if;
  if not app.has_perm('cashbox','configure',m.company_id) then raise exception 'Sin permiso para conciliar'; end if;
  select count(*) into bad from public.sale_payments p join public.sales s on s.id = p.sale_id
    where p.id = any(p_payments) and (s.company_id <> m.company_id or s.cancelled_at is not null);
  if bad > 0 then raise exception 'Hay cobros de otra sucursal o de ventas canceladas'; end if;
  if exists (select 1 from public.bank_links l where l.sale_payment_id = any(p_payments) and l.movement_id <> p_movement) then
    raise exception 'Alguno de esos cobros ya está conciliado con otro depósito';
  end if;
  delete from public.bank_links where movement_id = p_movement;
  insert into public.bank_links (movement_id, sale_payment_id, company_id) select p_movement, x, m.company_id from unnest(p_payments) x;
  update public.bank_movements set status = case when cardinality(p_payments) > 0 then 'conciliado' else 'pendiente' end,
    note = coalesce(p_note, note), matched_by = auth.uid(), matched_at = now(),
    matched_name = (select coalesce(full_name, email) from public.app_users where id = auth.uid())
  where id = p_movement;
end $$;
grant execute on function public.bank_link(uuid, uuid[], text) to authenticated;

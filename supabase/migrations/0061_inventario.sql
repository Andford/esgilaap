-- =====================================================================
-- 0061  Inventario de uniformes y productos (por talla).
--  · products.sizes / track_stock / min_stock
--  · stock_moves: entradas, ventas (automáticas al cobrar), ajustes, merma y conteo mensual. No se borra nada.
--  · Al cancelar una venta, su salida de inventario regresa sola.
-- =====================================================================
alter table public.products add column if not exists sizes text[] not null default '{}';
alter table public.products add column if not exists track_stock boolean not null default false;
alter table public.products add column if not exists min_stock int;

create table if not exists public.stock_moves (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id),
  product_id   uuid not null references public.products(id),
  size         text not null default '',
  qty          int not null check (qty <> 0),          -- + entra, − sale
  kind         text not null check (kind in ('entrada', 'venta', 'cancelacion', 'ajuste', 'merma', 'conteo')),
  sale_id      uuid references public.sales(id),
  expense_id   uuid references public.expenses(id),
  count_month  date,
  note         text,
  author_name  text,
  created_by   uuid references public.app_users(id) default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists sm_prod on public.stock_moves (product_id, size);
create index if not exists sm_sale on public.stock_moves (sale_id);
create or replace function app.guard_stock_move() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op <> 'INSERT' then raise exception 'Los movimientos de inventario no se editan ni se borran: registra un ajuste'; end if;
  new.author_name := coalesce(new.author_name, app.author_name(auth.uid()));
  if new.kind in ('ajuste', 'merma') and length(trim(coalesce(new.note, ''))) < 3 then raise exception 'Escribe el motivo del ajuste'; end if;
  return new;
end $$;
drop trigger if exists trg_guard_sm on public.stock_moves;
create trigger trg_guard_sm before insert or update or delete on public.stock_moves for each row execute function app.guard_stock_move();

alter table public.stock_moves enable row level security;
drop policy if exists sm_sel on public.stock_moves; create policy sm_sel on public.stock_moves for select using (app.can_cash(company_id) or app.can_billing(company_id));
drop policy if exists sm_ins on public.stock_moves; create policy sm_ins on public.stock_moves for insert
  with check (kind in ('entrada', 'ajuste', 'merma', 'conteo') and (app.has_perm('billing','edit',company_id) or app.has_perm('cashbox','configure',company_id)));
grant select, insert on public.stock_moves to authenticated;

create or replace view public.stock_levels with (security_invoker = true) as
  select company_id, product_id, size, sum(qty)::int as qty, max(created_at) as last_move
  from public.stock_moves group by company_id, product_id, size;
grant select on public.stock_levels to authenticated;

-- Venta de un producto con inventario: sale sola. (Lo importado de EVO no mueve inventario.)
create or replace function app.stock_on_sale() returns trigger language plpgsql security definer set search_path = public, app as $$
declare co uuid;
begin
  if new.kind <> 'producto' or new.product_id is null or coalesce((new.detail->>'evo')::boolean, false) then return new; end if;
  if not exists (select 1 from public.products where id = new.product_id and track_stock) then return new; end if;
  select company_id into co from public.sales where id = new.sale_id;
  insert into public.stock_moves (company_id, product_id, size, qty, kind, sale_id, author_name)
  values (co, new.product_id, coalesce(new.detail->>'size', ''), -greatest(coalesce(new.qty, 1), 1)::int, 'venta', new.sale_id, app.author_name(auth.uid()));
  return new;
end $$;
drop trigger if exists trg_stock_on_sale on public.sale_lines;
create trigger trg_stock_on_sale after insert on public.sale_lines for each row execute function app.stock_on_sale();

create or replace function app.stock_on_cancel() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if new.cancelled_at is not null and old.cancelled_at is null then
    insert into public.stock_moves (company_id, product_id, size, qty, kind, sale_id, note, author_name)
    select company_id, product_id, size, -sum(qty)::int, 'cancelacion', sale_id, 'Venta cancelada', app.author_name(auth.uid())
    from public.stock_moves where sale_id = new.id and kind = 'venta' group by company_id, product_id, size, sale_id having sum(qty) <> 0;
  end if;
  return new;
end $$;
drop trigger if exists trg_stock_on_cancel on public.sales;
create trigger trg_stock_on_cancel after update on public.sales for each row execute function app.stock_on_cancel();

grant execute on all functions in schema app to authenticated;
notify pgrst, 'reload schema';

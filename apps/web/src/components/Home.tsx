import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { formatMXN } from '../lib/money';
import { useUnread } from '../lib/unread';
import { PersonLink } from '../lib/person';
import { Icon, type IconName } from './icons';
import type { Ann } from './Announcements';

// Inicio: lo pendiente de hoy según los permisos de cada quien, anuncios recientes y accesos rápidos.
const go = (k: string) => window.dispatchEvent(new CustomEvent('esgila:go', { detail: k }));
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const addDays = (s: string, n: number) => new Date(new Date(`${s}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);

interface Tile { key: string; label: string; value: string; hint?: string; tone?: 'ok' | 'warn' | 'bad' | 'info'; to: string }
interface Bday { id: string; name: string; day: string; kind: 'student' | 'employee' }

export default function Home({ modules }: { modules: { key: string; label: string; icon: IconName }[] }) {
  const { user, can, companies, companyId } = useAuth();
  const { chats, anuncios } = useUnread();
  const [tiles, setTiles] = useState<Tile[]>([]); const [anns, setAnns] = useState<Ann[]>([]); const [bdays, setBdays] = useState<Bday[]>([]);
  const [calls, setCalls] = useState<{ id: string; full_name: string; next_contact_on: string }[]>([]);
  const t = todayMx();
  const ids = companyId === 'all' ? companies.map(c => c.id) : [companyId];
  const hour = +new Date().toLocaleTimeString('en-GB', { timeZone: 'America/Mexico_City', hour: '2-digit' });
  const hello = hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches';
  const first = (user?.full_name || user?.email || '').split(/[ @]/)[0];
  const seesStudents = ['view', 'edit', 'create', 'configure'].some(x => can('students', x));

  useEffect(() => {
    if (!ids.length) return;
    let alive = true;
    (async () => {
      const out: Tile[] = []; const jobs: Promise<void>[] = [];
      const cnt = (q: PromiseLike<{ count: number | null }>) => Promise.resolve(q).then(r => r.count ?? 0);
      if (can('cashbox')) jobs.push((async () => {
        const [p, open, req] = await Promise.all([
          supabase.from('sale_payments').select('amount_cents,payment_methods!inner(name),sales!inner(company_id,cancelled_at)').eq('paid_on', t).in('sales.company_id', ids).is('sales.cancelled_at', null).neq('payment_methods.name', 'Saldo a favor').limit(3000),
          cnt(supabase.from('cash_sessions').select('id', { count: 'exact', head: true }).in('company_id', ids).is('closed_at', null)),
          cnt(supabase.from('sales').select('id', { count: 'exact', head: true }).in('company_id', ids).not('cancel_requested_at', 'is', null).is('cancelled_at', null)),
        ]);
        const sum = ((p.data ?? []) as { amount_cents: number }[]).reduce((a, x) => a + Number(x.amount_cents), 0);
        out.push({ key: 'cobrado', label: 'Cobrado hoy', value: formatMXN(sum), hint: `${(p.data ?? []).length} cobros · ${open} caja${open === 1 ? '' : 's'} abierta${open === 1 ? '' : 's'}`, tone: 'ok', to: 'caja' });
        if (req) out.push({ key: 'cancel', label: 'Cancelaciones por autorizar', value: String(req), tone: 'warn', to: 'caja' });
        if (can('cashbox', 'configure')) {
          const [pr, bm] = await Promise.all([
            cnt(supabase.from('proofs').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('kind', 'transferencia').is('verified_at', null).is('voided_at', null)),
            cnt(supabase.from('bank_movements').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('status', 'pendiente')),
          ]);
          if (pr) out.push({ key: 'proofs', label: 'Transferencias por verificar', value: String(pr), hint: 'Comprobantes de papás sin revisar', tone: 'warn', to: 'caja' });
          if (bm) out.push({ key: 'bank', label: 'Depósitos por conciliar', value: String(bm), tone: 'warn', to: 'caja' });
        }
      })());
      if (can('billing') || can('cashbox')) jobs.push((async () => {
        let total = 0; const who = new Set<string>();
        for (let i = 0; i < 10; i++) {
          const r = await supabase.from('sale_balances').select('sale_id,student_id,balance_cents').in('company_id', ids).gt('balance_cents', 0).order('sale_id').range(i * 1000, i * 1000 + 999);
          for (const x of (r.data ?? []) as { student_id: string | null; balance_cents: number }[]) { total += Number(x.balance_cents); if (x.student_id) who.add(x.student_id); }
          if ((r.data ?? []).length < 1000) break;
        }
        out.push({ key: 'adeudo', label: 'Adeudos de ventas', value: formatMXN(total), hint: `${who.size} alumnas con saldo pendiente`, tone: total ? 'bad' : 'ok', to: 'caja' });
      })());
      if (seesStudents) jobs.push((async () => {
        const [act, trial, pc, st] = await Promise.all([
          cnt(supabase.from('students').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('is_active', true).eq('kind', 'alumna')),
          cnt(supabase.from('trial_classes').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('date', t).is('cancelled_at', null)),
          supabase.from('students').select('id,full_name,next_contact_on').in('company_id', ids).eq('kind', 'prospecto').not('next_contact_on', 'is', null).lte('next_contact_on', t).order('next_contact_on').limit(50),
          supabase.from('students').select('id,full_name,birth_date').in('company_id', ids).eq('is_active', true).eq('kind', 'alumna').not('birth_date', 'is', null).limit(3000),
        ]);
        out.push({ key: 'alumnas', label: 'Alumnas activas', value: String(act), hint: trial ? `${trial} clase${trial === 1 ? '' : 's'} muestra hoy` : undefined, tone: 'info', to: 'alumnas' });
        const pcs = (pc.data ?? []) as { id: string; full_name: string; next_contact_on: string }[];
        if (pcs.length) out.push({ key: 'llamar', label: 'Prospectos por llamar', value: String(pcs.length), hint: 'Alumnas → Prospectos', tone: 'warn', to: 'alumnas' });
        if (alive) setCalls(pcs);
        const week = Array.from({ length: 7 }, (_, i) => addDays(t, i).slice(5));
        const b: Bday[] = ((st.data ?? []) as { id: string; full_name: string; birth_date: string }[]).filter(s => week.includes(s.birth_date.slice(5)))
          .map(s => ({ id: s.id, name: s.full_name, day: s.birth_date.slice(5), kind: 'student' }));
        if (can('employees')) {
          const e = await supabase.from('employees').select('id,full_name,birth_date').in('company_id', ids).eq('state', 'activo').not('birth_date', 'is', null);
          for (const x of (e.data ?? []) as { id: string; full_name: string; birth_date: string }[]) if (week.includes(x.birth_date.slice(5))) b.push({ id: x.id, name: x.full_name, day: x.birth_date.slice(5), kind: 'employee' });
        }
        if (alive) setBdays(b.sort((x, y) => week.indexOf(x.day) - week.indexOf(y.day)));
      })());
      if (can('billing') || can('cashbox', 'configure')) jobs.push((async () => {
        const [p, l] = await Promise.all([
          supabase.from('products').select('id,sizes,min_stock').in('company_id', ids).eq('track_stock', true).eq('is_active', true).is('deleted_at', null),
          supabase.from('stock_levels').select('product_id,size,qty').in('company_id', ids),
        ]);
        const lv = (l.data ?? []) as { product_id: string; size: string | null; qty: number }[];
        let low = 0;
        for (const x of (p.data ?? []) as { id: string; sizes: string[] | null; min_stock: number | null }[])
          for (const z of x.sizes?.length ? x.sizes : ['']) if ((lv.find(v => v.product_id === x.id && (v.size ?? '') === z)?.qty ?? 0) <= (x.min_stock ?? 0)) low++;
        if (low) out.push({ key: 'stock', label: 'Inventario bajo', value: String(low), hint: 'tallas en o bajo el mínimo', tone: 'warn', to: 'inventario' });
      })());
      if (['view', 'edit', 'configure'].some(x => can('expenses', x))) jobs.push((async () => {
        const r = await supabase.from('expenses').select('amount_cents').in('company_id', ids).eq('month', `${t.slice(0, 7)}-01`).is('cancelled_at', null).limit(5000);
        out.push({ key: 'gastos', label: 'Gastos del mes', value: formatMXN(((r.data ?? []) as { amount_cents: number }[]).reduce((a, x) => a + Number(x.amount_cents), 0)), tone: 'info', to: 'gastos' });
      })());
      jobs.push((async () => {
        const r = await supabase.from('announcements').select('*').is('cancelled_at', null).order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(20);
        if (alive) setAnns(((r.data ?? []) as Ann[]).filter(a => (!a.ends_on || a.ends_on >= t) && (companyId === 'all' || !a.company_id || a.company_id === companyId)).slice(0, 3));
      })());
      await Promise.allSettled(jobs);
      const order = ['cobrado', 'adeudo', 'alumnas', 'llamar', 'cancel', 'proofs', 'bank', 'stock', 'gastos'];
      if (alive) setTiles(out.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)));
    })();
    return () => { alive = false; };
  }, [companyId, companies.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const tone = { ok: 'text-green-700', warn: 'text-amber-700', bad: 'text-red-700', info: 'text-slate-800' };
  const dayLabel = (d: string) => d === t.slice(5) ? 'Hoy' : d === addDays(t, 1).slice(5) ? 'Mañana' : new Date(`2026-${d}T12:00:00`).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric' });
  return (
    <div className="space-y-5">
      <div>
        <p className="text-xl font-semibold">{hello}{first ? `, ${first}` : ''} 👋</p>
        <p className="text-sm text-slate-500 first-letter:uppercase">{new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', weekday: 'long', day: 'numeric', month: 'long' })}</p>
      </div>

      {(chats > 0 || anuncios > 0) && <div className="flex flex-wrap gap-2">
        {chats > 0 && <button className="rounded-xl bg-brand px-4 py-2 text-sm text-white" onClick={() => go('chats')}>💬 {chats} mensaje{chats === 1 ? '' : 's'} sin leer</button>}
        {anuncios > 0 && <button className="rounded-xl bg-amber-100 px-4 py-2 text-sm text-amber-900" onClick={() => go('anuncios')}>📢 {anuncios} anuncio{anuncios === 1 ? '' : 's'} nuevo{anuncios === 1 ? '' : 's'}</button>}
      </div>}

      {tiles.length > 0 && <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map(x => <button key={x.key} onClick={() => go(x.to)} className="rounded-2xl bg-white p-4 text-left shadow-sm transition hover:shadow-md">
          <p className="text-xs text-slate-500">{x.label}</p>
          <p className={`mt-1 text-xl font-semibold sm:text-2xl ${tone[x.tone ?? 'info']}`}>{x.value}</p>
          {x.hint && <p className="mt-0.5 text-[11px] text-slate-400">{x.hint}</p>}
        </button>)}
      </div>}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-2 rounded-2xl bg-white p-4 shadow-sm">
          <div className="flex items-center"><h3 className="flex-1 font-semibold">📢 Anuncios</h3><button className="text-sm text-brand underline" onClick={() => go('anuncios')}>Ver todos</button></div>
          {anns.map(a => <button key={a.id} onClick={() => go('anuncios')} className="block w-full rounded-xl border border-slate-100 p-3 text-left hover:bg-slate-50">
            <p className="text-sm font-medium">{a.pinned && '📌 '}{a.title}</p>
            {a.body && <p className="line-clamp-2 text-xs text-slate-500">{a.body}</p>}
            <p className="mt-1 text-[11px] text-slate-400">{a.author_name} · {new Date(a.created_at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}</p>
          </button>)}
          {!anns.length && <p className="text-sm text-slate-400">Sin anuncios vigentes.</p>}
        </section>

        {(bdays.length > 0 || calls.length > 0) && <section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
          {bdays.length > 0 && <div><h3 className="mb-1 font-semibold">🎂 Cumpleaños de la semana</h3>
            {bdays.map(b => <p key={`${b.kind}${b.id}`} className="flex items-center gap-2 py-0.5 text-sm">
              <span className={`w-24 shrink-0 text-xs capitalize ${b.day === t.slice(5) ? 'font-semibold text-brand' : 'text-slate-500'}`}>{dayLabel(b.day)}</span>
              <PersonLink kind={b.kind} id={b.id}>{b.name}</PersonLink>{b.kind === 'employee' && <span className="text-[11px] text-slate-400">equipo</span>}</p>)}</div>}
          {calls.length > 0 && <div><h3 className="mb-1 font-semibold">📞 Prospectos por llamar</h3>
            {calls.slice(0, 8).map(c => <p key={c.id} className="flex items-center gap-2 py-0.5 text-sm">
              <span className={`w-24 shrink-0 text-xs ${c.next_contact_on < t ? 'text-red-600' : 'text-slate-500'}`}>{c.next_contact_on < t ? `atrasado ${c.next_contact_on.slice(5)}` : 'hoy'}</span>
              <PersonLink kind="student" id={c.id}>{c.full_name}</PersonLink></p>)}
            {calls.length > 8 && <button className="text-xs text-brand underline" onClick={() => go('alumnas')}>y {calls.length - 8} más</button>}</div>}
        </section>}
      </div>

      <section>
        <h3 className="mb-2 font-semibold">Accesos rápidos</h3>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
          {modules.filter(m => m.key !== 'inicio').map(m => <button key={m.key} onClick={() => go(m.key)}
            className="flex flex-col items-center gap-1.5 rounded-2xl bg-white p-3 text-center text-xs shadow-sm transition hover:shadow-md">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand/10 text-brand"><Icon name={m.icon} className="h-5 w-5" /></span>{m.label}</button>)}
        </div>
      </section>
    </div>
  );
}

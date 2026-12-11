import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { openPerson } from '../lib/person';
import { formatMXN } from '../lib/money';
import { Icon, type IconName } from './icons';

// Búsqueda: la barra de arriba busca alumnas, ventas (folio o nombre), empleados y también apartados de la app;
// la del menú lateral filtra los apartados (incluye las pestañas internas, ej. "conciliación" → Caja).
export interface NavEntry { id: string; label: string; path: string; icon: IconName; keywords?: string; go: () => void }
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
export const matchEntries = (entries: NavEntry[], q: string) => {
  const t = norm(q.trim()); if (!t) return [];
  return entries.filter(e => norm(`${e.label} ${e.path} ${e.keywords ?? ''}`).includes(t)).slice(0, 8);
};

interface Hit { key: string; kind: 'alumna' | 'venta' | 'empleado'; title: string; sub: string; act: () => void }

export function GlobalSearch({ entries }: { entries: NavEntry[] }) {
  const { can, companyId } = useAuth();
  const [q, setQ] = useState(''); const [hits, setHits] = useState<Hit[]>([]); const [open, setOpen] = useState(false); const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(0); const box = useRef<HTMLDivElement>(null); const input = useRef<HTMLInputElement>(null);
  const seeStudents = can('students') || can('billing') || can('cashbox'); const seeSales = can('cashbox') || can('billing'); const seeEmps = can('employees');
  const mods = useMemo(() => matchEntries(entries, q), [entries, q]);
  useEffect(() => {
    const t = q.trim(); if (t.length < 2) { setHits([]); return; }
    const timer = window.setTimeout(async () => {
      setBusy(true); const out: Hit[] = []; const like = `%${t.replace(/[%_,()]/g, ' ')}%`; const num = /^\d+$/.test(t) ? +t : null;
      const jobs: PromiseLike<unknown>[] = [];
      if (seeStudents) {
        let s = supabase.from('students').select('id,full_name,evo_id,is_active,kind,company_id').or(`full_name.ilike.${like},evo_id.eq.${t.replace(/[,()]/g, '')}`).order('is_active', { ascending: false }).order('full_name').limit(8);
        if (companyId !== 'all') s = s.eq('company_id', companyId);
        jobs.push(s.then(r => { for (const x of (r.data ?? []) as { id: string; full_name: string; evo_id: string | null; is_active: boolean; kind: string }[])
          out.push({ key: `s${x.id}`, kind: 'alumna', title: x.full_name, sub: `${x.kind === 'prospecto' ? 'Prospecto' : x.is_active ? 'Alumna activa' : 'Baja'}${x.evo_id ? ` · ID ${x.evo_id}` : ''}`, act: () => openPerson('student', x.id) }); }));
      }
      if (seeSales) {
        let s = supabase.from('sales').select('id,folio,sold_on,total_cents,customer_name,student_id,cancelled_at,students(full_name)').order('sold_on', { ascending: false }).limit(6);
        s = num !== null ? s.eq('folio', num) : s.ilike('customer_name', like);
        if (companyId !== 'all') s = s.eq('company_id', companyId);
        jobs.push(s.then(r => { for (const x of (r.data ?? []) as unknown as { id: string; folio: number; sold_on: string; total_cents: number; customer_name: string | null; student_id: string | null; cancelled_at: string | null; students: { full_name: string } | null }[])
          out.push({ key: `v${x.id}`, kind: 'venta', title: `Folio ${x.folio} · ${formatMXN(Number(x.total_cents))}${x.cancelled_at ? ' · cancelada' : ''}`, sub: `${x.students?.full_name ?? x.customer_name ?? 'Mostrador'} · ${x.sold_on}`,
            act: () => x.student_id ? openPerson('student', x.student_id) : window.dispatchEvent(new CustomEvent('esgila:go', { detail: 'caja' })) }); }));
      }
      if (seeEmps) {
        let e = supabase.from('employees').select('id,full_name,job_title,state').ilike('full_name', like).order('full_name').limit(5);
        if (companyId !== 'all') e = e.eq('company_id', companyId);
        jobs.push(e.then(r => { for (const x of (r.data ?? []) as { id: string; full_name: string; job_title: string | null; state: string }[])
          out.push({ key: `e${x.id}`, kind: 'empleado', title: x.full_name, sub: `${x.job_title ?? 'Empleado'}${x.state !== 'activo' ? ` · ${x.state}` : ''}`, act: () => openPerson('employee', x.id) }); }));
      }
      await Promise.allSettled(jobs); setHits(out); setBusy(false); setSel(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [q, companyId, seeStudents, seeSales, seeEmps]);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); setOpen(true); } };
    document.addEventListener('mousedown', h); window.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); window.removeEventListener('keydown', k); };
  }, []);
  const all: { key: string; act: () => void }[] = [...mods.map(m => ({ key: m.id, act: m.go })), ...hits];
  const pick = (a: () => void) => { a(); setOpen(false); setQ(''); input.current?.blur(); };
  const label = { alumna: '🤸', venta: '🧾', empleado: '👤' };
  return (
    <div ref={box} className="relative order-last w-full min-w-0 sm:order-none sm:w-auto sm:max-w-md sm:flex-1">
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 shadow-sm">
        <Icon name="search" className="h-4 w-4 shrink-0 text-slate-400" />
        <input ref={input} className="min-w-0 flex-1 border-0 bg-transparent p-0 text-sm focus:outline-none focus:ring-0" placeholder="Buscar alumna, folio, empleado o apartado…"
          value={q} onChange={e => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
          onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(s + 1, all.length - 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => Math.max(s - 1, 0)); }
            if (e.key === 'Enter' && all[sel]) pick(all[sel].act); if (e.key === 'Escape') setOpen(false); }} />
        <span className="hidden text-[10px] text-slate-400 lg:block">Ctrl K</span>
      </div>
      {open && q.trim().length > 0 && <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-[70vh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl sm:min-w-[24rem]">
        {mods.length > 0 && <p className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Apartados</p>}
        {mods.map((m, i) => <button key={m.id} onClick={() => pick(m.go)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-50 ${sel === i ? 'bg-slate-100' : ''}`}>
          <Icon name={m.icon} className="h-4 w-4 text-slate-400" /><span className="flex-1">{m.label}</span><span className="text-[11px] text-slate-400">{m.path}</span></button>)}
        {hits.length > 0 && <p className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Resultados</p>}
        {hits.map((h, i) => <button key={h.key} onClick={() => pick(h.act)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-50 ${sel === mods.length + i ? 'bg-slate-100' : ''}`}>
          <span>{label[h.kind]}</span><span className="min-w-0 flex-1"><span className="block truncate">{h.title}</span><span className="block truncate text-[11px] text-slate-500">{h.sub}</span></span></button>)}
        {busy && <p className="px-3 py-2 text-xs text-slate-400">Buscando…</p>}
        {!busy && q.trim().length >= 2 && !mods.length && !hits.length && <p className="px-3 py-3 text-sm text-slate-400">Sin resultados para "{q}".</p>}
      </div>}
    </div>
  );
}

/** Buscador del menú lateral: filtra los apartados y pestañas. */
export function MenuSearch({ entries, compact }: { entries: NavEntry[]; compact: boolean }) {
  const [q, setQ] = useState(''); const res = matchEntries(entries, q);
  if (compact) return null;
  return (
    <div className="relative px-3 pb-1">
      <input className="w-full rounded-lg border-0 bg-white/10 px-3 py-1.5 text-sm text-white placeholder:text-white/40 focus:bg-white/15 focus:outline-none focus:ring-1 focus:ring-white/30"
        placeholder="Buscar apartado…" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && res[0]) { res[0].go(); setQ(''); } if (e.key === 'Escape') setQ(''); }} />
      {q && <div className="mt-1 space-y-0.5 rounded-lg bg-white/5 p-1">
        {res.map(e => <button key={e.id} onClick={() => { e.go(); setQ(''); }} className="block w-full rounded-md px-2 py-1.5 text-left text-sm text-white/80 hover:bg-white/10">
          {e.label}<span className="block text-[10px] text-white/40">{e.path}</span></button>)}
        {!res.length && <p className="px-2 py-1.5 text-xs text-white/40">No encontré ese apartado.</p>}
      </div>}
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { PersonLink } from '../lib/person';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { usePersisted } from '../lib/usePersisted';
import { formatMXN } from '../lib/money';
import { ModuleTabs } from './ui';

// Panel de reportes de alumnas y planes, por mes y sucursal (o ambas).
const field = 'rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand';
const money = (c: number) => formatMXN(Math.round(c));
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const ml = (ym: string) => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(2, 4)}`;
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const addM = (ym: string, n: number) => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const lastDay = (ym: string) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).toISOString().slice(0, 10);
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)} %` : '—');
const WD = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

interface Stu { id: string; company_id: string; full_name: string; kind: string; created_at: string; enrolled_on: string | null; became_student_on: string | null; withdrawn_on: string | null; withdrawal_reason: string | null; family_id: string | null }
interface Sub { id: string; company_id: string; plan_id: string; student_id: string | null; family_id: string | null; start_month: string; end_month: string | null }
interface Plan { id: string; discipline: string; name: string; hours_per_week: number | null }
interface Line { subscription_id: string | null; month: string | null; kind: string; amount_cents: number; student_id: string | null }

const startOf = (s: Stu) => s.became_student_on ?? s.enrolled_on ?? s.created_at.slice(0, 10);
const activeAt = (s: Stu, day: string) => s.kind === 'alumna' && startOf(s) <= day && (!s.withdrawn_on || s.withdrawn_on > day);
const subIn = (x: Sub, m: string) => x.start_month <= m && (!x.end_month || x.end_month >= m);

export default function Reports() {
  const { companies, companyId } = useAuth();
  const [co, setCo] = usePersisted('reportes.sucursal', companyId !== 'all' ? companyId : 'all');
  const [tab, setTab] = usePersisted('reportes.tab', 'resumen');
  const [month, setMonth] = useState(todayMx().slice(0, 7));
  const ids = useMemo(() => (co === 'all' ? companies.map(c => c.id) : [co]), [co, companies]);
  const tabs: [string, string][] = [['resumen', 'Resumen'], ['alumnas', 'Altas y bajas'], ['planes', 'Planes'], ['grupos', 'Ocupación de grupos'], ['asistencia', 'Asistencia'], ['prospectos', 'Prospectos']];
  return (
    <div className="space-y-4">
      <ModuleTabs id="reportes" tabs={tabs} value={tab} onChange={setTab} right={<>
        <input type="month" className={field} value={month} onChange={e => setMonth(e.target.value)} />
        <select className={field} value={co} onChange={e => setCo(e.target.value)}>
          {companies.length > 1 && <option value="all">Ambas sucursales</option>}{companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}</select></>} />
      {ids.length > 0 && <Body tab={tab} ids={ids} month={month} names={Object.fromEntries(companies.map(c => [c.id, c.trade_name]))} />}
    </div>
  );
}

interface Data { stu: Stu[]; subs: Sub[]; plans: Plan[]; lines: Line[] }
function Body({ tab, ids, month, names }: { tab: string; ids: string[]; month: string; names: Record<string, string> }) {
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState<string | null>(null);
  const key = ids.join(',');
  useEffect(() => {
    setD(null); setErr(null);
    const from6 = `${addM(month, -5)}-01`, to = `${month}-01`;
    (async () => {
      // Se pagina porque PostgREST entrega máximo 1000 filas por consulta.
      async function all<T>(q: () => any): Promise<T[]> {   // eslint-disable-line @typescript-eslint/no-explicit-any
        const out: T[] = [];
        for (let p = 0; ; p++) { const r = await q().range(p * 1000, p * 1000 + 999); if (r.error) throw r.error; out.push(...(r.data as T[])); if ((r.data as T[]).length < 1000) break; }
        return out;
      }
      try {
        const [stu, subs, plans, lines] = await Promise.all([
          all<Stu>(() => supabase.from('students').select('id,company_id,full_name,kind,created_at,enrolled_on,became_student_on,withdrawn_on,withdrawal_reason,family_id').in('company_id', ids).order('id')),
          all<Sub>(() => supabase.from('subscriptions').select('id,company_id,plan_id,student_id,family_id,start_month,end_month').in('company_id', ids).is('cancelled_at', null).lte('start_month', to).or(`end_month.is.null,end_month.gte.${from6}`).order('id')),
          all<Plan>(() => supabase.from('plans').select('id,discipline,name,hours_per_week').in('company_id', ids).order('id')),
          all<Line>(() => supabase.from('sale_lines').select('subscription_id,month,kind,amount_cents,student_id,sales!inner(company_id,cancelled_at)').in('sales.company_id', ids).is('sales.cancelled_at', null)
            .in('kind', ['mensualidad', 'cambio_plan']).gte('month', from6).lte('month', to).order('id')),
        ]);
        const pre = await all<{ subscription_id: string; month: string; amount_cents: number }>(() => supabase.from('plan_prepaid_months').select('subscription_id,month,amount_cents').in('company_id', ids).gte('month', from6).lte('month', to).order('prepayment_id'));
        setD({ stu, subs, plans, lines: [...lines, ...pre.map(p => ({ subscription_id: p.subscription_id, month: p.month, kind: 'mensualidad', amount_cents: p.amount_cents, student_id: null }))] });
      } catch (e) { setErr((e as Error).message); }
    })();
  }, [key, month]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <p className="rounded bg-red-50 p-2 text-sm text-red-700">{err}</p>;
  if (!d) return <p className="text-sm text-slate-400">Calculando…</p>;
  if (tab === 'alumnas') return <Moves d={d} month={month} />;
  if (tab === 'planes') return <Plans d={d} month={month} names={names} multi={ids.length > 1} />;
  if (tab === 'grupos') return <Groups ids={ids} month={month} names={names} />;
  if (tab === 'asistencia') return <Attendance ids={ids} month={month} />;
  if (tab === 'prospectos') return <Prospects ids={ids} month={month} />;
  return <Summary d={d} month={month} />;
}

function Kpi({ label, value, sub, tone }: { label: string; value: string | number; sub?: string; tone?: 'green' | 'red' }) {
  return <div className="rounded-2xl bg-white p-4 shadow-sm"><p className="text-xs text-slate-500">{label}</p>
    <p className={`text-2xl font-semibold ${tone === 'green' ? 'text-green-700' : tone === 'red' ? 'text-red-700' : ''}`}>{value}</p>{sub && <p className="text-xs text-slate-500">{sub}</p>}</div>;
}
function Bars({ rows, fmt = String }: { rows: { label: string; value: number; hint?: string }[]; fmt?: (n: number) => string }) {
  const max = Math.max(1, ...rows.map(r => r.value));
  return <div className="space-y-1.5">{rows.map(r => <div key={r.label} className="flex items-center gap-2 text-sm">
    <span className="w-28 shrink-0 truncate text-xs text-slate-600" title={r.label}>{r.label}</span>
    <div className="h-5 flex-1 rounded bg-slate-100"><div className="h-5 rounded bg-brand/70" style={{ width: `${(r.value / max) * 100}%` }} /></div>
    <span className="w-28 shrink-0 text-right text-xs font-medium">{fmt(r.value)}{r.hint ? <span className="ml-1 font-normal text-slate-400">{r.hint}</span> : null}</span></div>)}</div>;
}

// Métricas por mes que usan Resumen y la tendencia
function monthStats(d: Data, ym: string) {
  const first = `${ym}-01`, last = lastDay(ym), prevLast = lastDay(addM(ym, -1));
  const startActive = d.stu.filter(s => activeAt(s, prevLast)).length;
  const active = d.stu.filter(s => activeAt(s, last));
  const altas = d.stu.filter(s => s.kind === 'alumna' && startOf(s) >= first && startOf(s) <= last);
  const bajas = d.stu.filter(s => s.withdrawn_on && s.withdrawn_on >= first && s.withdrawn_on <= last);
  const subs = d.subs.filter(x => subIn(x, first));
  const withPlan = new Set<string>(); const famStu = new Map<string, string[]>();
  for (const s of d.stu) if (s.family_id) famStu.set(s.family_id, [...(famStu.get(s.family_id) ?? []), s.id]);
  for (const x of subs) { if (x.student_id) withPlan.add(x.student_id); else if (x.family_id) for (const id of famStu.get(x.family_id) ?? []) withPlan.add(id); }
  const income = d.lines.filter(l => l.month === first).reduce((n, l) => n + Number(l.amount_cents), 0);
  return { startActive, active, altas, bajas, subs, withPlan: active.filter(s => withPlan.has(s.id)).length, income,
    retention: startActive ? (startActive - bajas.filter(s => startOf(s) <= prevLast).length) / startActive : 0 };
}

function Summary({ d, month }: { d: Data; month: string }) {
  const m = monthStats(d, month);
  const trend = Array.from({ length: 6 }, (_, i) => addM(month, i - 5)).map(ym => ({ ym, ...monthStats(d, ym) }));
  const avg = m.subs.length ? m.income / m.subs.length : 0;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="Alumnas activas al cierre" value={m.active.length} sub={`${m.withPlan} con plan · ${m.active.length - m.withPlan} sin plan`} />
        <Kpi label="Altas del mes" value={m.altas.length} tone="green" />
        <Kpi label="Bajas del mes" value={m.bajas.length} tone={m.bajas.length ? 'red' : undefined} />
        <Kpi label="Retención" value={m.startActive ? `${(m.retention * 100).toFixed(1)} %` : '—'} sub={`de ${m.startActive} activas al iniciar el mes`} />
        <Kpi label="Planes activos" value={m.subs.length} sub={`venta del mes ${money(m.income)} · promedio ${money(avg)}`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Alumnas activas · últimos 6 meses</h4>
          <Bars rows={trend.map(t => ({ label: ml(t.ym), value: t.active.length, hint: `+${t.altas.length} −${t.bajas.length}` }))} /></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Venta de planes · últimos 6 meses</h4>
          <Bars rows={trend.map(t => ({ label: ml(t.ym), value: t.income, hint: `${t.subs.length} planes` }))} fmt={money} /></div>
      </div>
      <p className="text-xs text-slate-500">"Activas" son alumnas inscritas al último día del mes que no se han dado de baja. "Venta de planes" cuenta las mensualidades que corresponden al mes (cobradas en Caja o pagadas por adelantado), sin importar cuándo se pagaron. Retención = activas al iniciar el mes que no se dieron de baja en el mes.</p>
    </div>
  );
}

function Moves({ d, month }: { d: Data; month: string }) {
  const m = monthStats(d, month);
  const reasons = new Map<string, number>(); for (const s of m.bajas) reasons.set(s.withdrawal_reason ?? 'Sin motivo', (reasons.get(s.withdrawal_reason ?? 'Sin motivo') ?? 0) + 1);
  const list = (rows: Stu[], date: (s: Stu) => string, extra?: (s: Stu) => string) => <div className="max-h-96 overflow-y-auto">{rows.sort((a, b) => date(a).localeCompare(date(b))).map(s =>
    <p key={s.id} className="flex justify-between border-b py-1 text-sm last:border-0"><span><PersonLink kind="student" id={s.id}>{s.full_name}</PersonLink>{extra && <span className="ml-1 text-xs text-slate-500">{extra(s)}</span>}</span><span className="text-xs text-slate-500">{date(s)}</span></p>)}
    {!rows.length && <p className="text-sm text-slate-400">Ninguna.</p>}</div>;
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-2 text-sm font-semibold text-green-700">Altas · {m.altas.length}</h4>{list(m.altas, startOf)}</div>
      <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-2 text-sm font-semibold text-red-700">Bajas · {m.bajas.length}</h4>{list(m.bajas, s => s.withdrawn_on!, s => s.withdrawal_reason ?? '')}</div>
      <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Motivos de baja</h4>
        <Bars rows={[...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value, hint: pct(value, m.bajas.length) }))} />
        {!m.bajas.length && <p className="text-sm text-slate-400">Sin bajas en el mes.</p>}</div>
    </div>
  );
}

function Plans({ d, month, names, multi }: { d: Data; month: string; names: Record<string, string>; multi: boolean }) {
  const first = `${month}-01`;
  const subs = d.subs.filter(x => subIn(x, first));
  const plan = (id: string) => d.plans.find(p => p.id === id);
  const incBySub = new Map<string, number>(); for (const l of d.lines) if (l.month === first && l.subscription_id) incBySub.set(l.subscription_id, (incBySub.get(l.subscription_id) ?? 0) + Number(l.amount_cents));
  const rows = new Map<string, { disc: string; name: string; co: string; n: number; inc: number; paid: number }>();
  for (const x of subs) {
    const p = plan(x.plan_id); const k = `${x.company_id}|${x.plan_id}`;
    const r = rows.get(k) ?? { disc: p?.discipline ?? '—', name: p?.name ?? '—', co: names[x.company_id] ?? '', n: 0, inc: 0, paid: 0 };
    r.n++; const inc = incBySub.get(x.id) ?? 0; r.inc += inc; if (inc > 0) r.paid++; rows.set(k, r);
  }
  const list = [...rows.values()].sort((a, b) => a.disc.localeCompare(b.disc) || b.n - a.n);
  const byDisc = new Map<string, { n: number; inc: number }>(); for (const r of list) { const x = byDisc.get(r.disc) ?? { n: 0, inc: 0 }; x.n += r.n; x.inc += r.inc; byDisc.set(r.disc, x); }
  const hours = new Map<string, number>(); for (const x of subs) { const h = plan(x.plan_id)?.hours_per_week; const k = h ? `${h} h` : 'Otro'; hours.set(k, (hours.get(k) ?? 0) + 1); }
  const tot = list.reduce((n, r) => n + r.inc, 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Planes por disciplina</h4>
          <Bars rows={[...byDisc.entries()].sort((a, b) => b[1].n - a[1].n).map(([label, x]) => ({ label, value: x.n, hint: money(x.inc) }))} /></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Planes por horas a la semana</h4>
          <Bars rows={[...hours.entries()].sort((a, b) => parseFloat(a[0]) - parseFloat(b[0])).map(([label, value]) => ({ label, value, hint: pct(value, subs.length) }))} /></div>
      </div>
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Disciplina</th><th className="px-3 py-2">Plan</th>{multi && <th className="px-3 py-2">Sucursal</th>}
          <th className="px-3 py-2 text-right">Activos</th><th className="px-3 py-2 text-right">Pagados del mes</th><th className="px-3 py-2 text-right">Venta del mes</th><th className="px-3 py-2 text-right">% de la venta</th></tr></thead>
        <tbody>{list.map(r => <tr key={`${r.co}${r.disc}${r.name}`} className="border-t"><td className="px-3 py-1.5">{r.disc}</td><td className="px-3 py-1.5 font-medium">{r.name}</td>{multi && <td className="px-3 py-1.5 text-xs">{r.co}</td>}
          <td className="px-3 py-1.5 text-right">{r.n}</td><td className="px-3 py-1.5 text-right">{r.paid}<span className="ml-1 text-xs text-slate-400">{pct(r.paid, r.n)}</span></td>
          <td className="px-3 py-1.5 text-right">{money(r.inc)}</td><td className="px-3 py-1.5 text-right text-xs">{pct(r.inc, tot)}</td></tr>)}
          {!list.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">No hay planes activos en el mes.</td></tr>}
          {list.length > 0 && <tr className="border-t bg-slate-50 font-semibold"><td className="px-3 py-1.5" colSpan={multi ? 3 : 2}>Total</td><td className="px-3 py-1.5 text-right">{subs.length}</td>
            <td className="px-3 py-1.5 text-right">{list.reduce((n, r) => n + r.paid, 0)}</td><td className="px-3 py-1.5 text-right">{money(tot)}</td><td /></tr>}</tbody></table></div>
      <p className="text-xs text-slate-500">"Pagados del mes" son los planes con la mensualidad de este mes ya cobrada (completa o en parte). Los que faltan se ven en Caja → Adeudos.</p>
    </div>
  );
}

function Groups({ ids, month, names }: { ids: string[]; month: string; names: Record<string, string> }) {
  interface G { id: string; company_id: string; activity: string; start_time: string; end_time: string; capacity: number | null; discipline: string | null }
  const [rows, setRows] = useState<{ g: G; load: Record<number, number> }[] | null>(null);
  useEffect(() => {
    setRows(null);
    (async () => {
      const r = await supabase.from('class_groups').select('id,company_id,activity,start_time,end_time,capacity,discipline').in('company_id', ids).eq('is_active', true).order('activity').order('start_time');
      const gs = (r.data as G[]) ?? [];
      const loads = await Promise.all(gs.map(g => supabase.rpc('group_load', { p_class: g.id, p_month: `${month}-01` })));
      setRows(gs.map((g, i) => ({ g, load: Object.fromEntries(((loads[i].data ?? []) as { weekday: number; taken: number }[]).map(x => [x.weekday, x.taken])) })));
    })();
  }, [ids.join(','), month]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rows) return <p className="text-sm text-slate-400">Calculando…</p>;
  const days = [1, 2, 3, 4, 5, 6];
  const cell = (n: number | undefined, cap: number | null) => {
    if (!n) return <span className="text-slate-300">·</span>;
    if (!cap) return <span>{n}</span>;
    const r = n / cap;
    return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${r >= 1 ? 'bg-red-100 text-red-700' : r >= 0.8 ? 'bg-amber-100 text-amber-800' : 'bg-green-100 text-green-700'}`}>{n}/{cap}</span>;
  };
  let used = 0, cap = 0; for (const { g, load } of rows) if (g.capacity) for (const d of days) if (load[d]) { used += load[d]; cap += g.capacity; }
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Kpi label="Ocupación general" value={cap ? pct(used, cap) : '—'} sub={`${used} lugares ocupados de ${cap} (días con clase y cupo definido)`} />
        <Kpi label="Grupos llenos" value={rows.filter(({ g, load }) => g.capacity && days.some(d => (load[d] ?? 0) >= g.capacity!)).length} tone="red" />
        <Kpi label="Grupos sin cupo definido" value={rows.filter(r => !r.g.capacity).length} sub="defínelo en Cobranza → Grupos y cupo" />
      </div>
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Clase</th><th className="px-3 py-2">Horario</th>{ids.length > 1 && <th className="px-3 py-2">Sucursal</th>}
          {days.map(d => <th key={d} className="px-2 py-2 text-center">{WD[d]}</th>)}</tr></thead>
        <tbody>{rows.map(({ g, load }) => <tr key={g.id} className="border-t"><td className="px-3 py-1.5 font-medium">{g.activity}</td><td className="px-3 py-1.5 text-xs">{g.start_time}–{g.end_time}</td>
          {ids.length > 1 && <td className="px-3 py-1.5 text-xs">{names[g.company_id]}</td>}{days.map(d => <td key={d} className="px-2 py-1.5 text-center">{cell(load[d], g.capacity)}</td>)}</tr>)}</tbody></table></div>
      <p className="text-xs text-slate-500">Cuenta las alumnas con plan en ese grupo y día, más las de la última lista de EVO. Verde: hay lugar · amarillo: 80 % o más · rojo: lleno.</p>
    </div>
  );
}

function Attendance({ ids, month }: { ids: string[]; month: string }) {
  interface A { student_id: string; class_id: string; date: string; arrival: string | null; extra: boolean; annulled: boolean }
  const [d, setD] = useState<{ att: A[]; cls: Record<string, string>; stu: Record<string, string> } | null>(null);
  useEffect(() => {
    setD(null);
    (async () => {
      const out: A[] = [];
      for (let p = 0; ; p++) {
        const r = await supabase.from('student_attendance_latest').select('student_id,class_id,date,arrival,extra,annulled').in('company_id', ids).gte('date', `${month}-01`).lte('date', lastDay(month)).order('date').range(p * 1000, p * 1000 + 999);
        out.push(...((r.data as A[]) ?? [])); if ((r.data ?? []).length < 1000) break;
      }
      const [c, s] = await Promise.all([supabase.from('class_groups').select('id,activity,start_time').in('company_id', ids),
        supabase.from('students').select('id,full_name').in('id', [...new Set(out.map(a => a.student_id))].slice(0, 900))]);
      setD({ att: out.filter(a => !a.annulled), cls: Object.fromEntries(((c.data ?? []) as { id: string; activity: string; start_time: string }[]).map(x => [x.id, `${x.activity} ${x.start_time}`])),
        stu: Object.fromEntries(((s.data ?? []) as { id: string; full_name: string }[]).map(x => [x.id, x.full_name])) });
    })();
  }, [ids.join(','), month]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <p className="text-sm text-slate-400">Calculando…</p>;
  const came = d.att.filter(a => a.arrival), missed = d.att.filter(a => !a.arrival);
  const byClass = new Map<string, { c: number; t: number }>(); for (const a of d.att.filter(a => !a.extra)) { const x = byClass.get(a.class_id) ?? { c: 0, t: 0 }; x.t++; if (a.arrival) x.c++; byClass.set(a.class_id, x); }
  const byStu = new Map<string, number>(); for (const a of missed) byStu.set(a.student_id, (byStu.get(a.student_id) ?? 0) + 1);
  const regular = d.att.filter(a => !a.extra);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <Kpi label="Asistencia del mes" value={pct(regular.filter(a => a.arrival).length, regular.length)} sub={`${regular.length} lugares en lista`} />
        <Kpi label="Asistencias" value={came.length} tone="green" />
        <Kpi label="Faltas" value={missed.length} tone={missed.length ? 'red' : undefined} />
        <Kpi label="Vinieron un día que no les tocaba" value={d.att.filter(a => a.extra).length} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Asistencia por clase</h4>
          <Bars rows={[...byClass.entries()].map(([id, x]) => ({ label: d.cls[id] ?? '—', value: x.t ? Math.round((x.c / x.t) * 1000) / 10 : 0, hint: `${x.c}/${x.t}` })).sort((a, b) => a.value - b.value)} fmt={n => `${n} %`} /></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Más faltas en el mes</h4>
          <Bars rows={[...byStu.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([id, value]) => ({ label: d.stu[id] ?? '—', value }))} />
          {!byStu.size && <p className="text-sm text-slate-400">Sin faltas.</p>}</div>
      </div>
      <p className="text-xs text-slate-500">Sale de las listas que se pasan en Alumnas. Si un día no se pasó lista, ese día no cuenta.</p>
    </div>
  );
}

function Prospects({ ids, month }: { ids: string[]; month: string }) {
  interface T { id: string; student_id: string; date: string; attended: boolean | null; students: { full_name: string; kind: string; became_student_on: string | null; source: string | null } }
  const [rows, setRows] = useState<T[] | null>(null);
  useEffect(() => {
    setRows(null);
    supabase.from('trial_classes').select('id,student_id,date,attended,students!inner(full_name,kind,became_student_on,source)').in('company_id', ids).is('cancelled_at', null)
      .gte('date', `${month}-01`).lte('date', lastDay(month)).order('date').then(r => setRows((r.data as unknown as T[]) ?? []));
  }, [ids.join(','), month]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rows) return <p className="text-sm text-slate-400">Calculando…</p>;
  const went = rows.filter(r => r.attended), signed = rows.filter(r => r.students.kind === 'alumna');
  const src = new Map<string, number>(); for (const r of rows) src.set(r.students.source || 'Sin dato', (src.get(r.students.source || 'Sin dato') ?? 0) + 1);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <Kpi label="Clases muestra agendadas" value={rows.length} />
        <Kpi label="Vinieron" value={went.length} sub={pct(went.length, rows.length)} />
        <Kpi label="Se inscribieron" value={signed.length} tone="green" sub={`conversión ${pct(signed.length, rows.length)}`} />
        <Kpi label="Pendientes de inscribir" value={went.length - went.filter(r => r.students.kind === 'alumna').length} sub="vinieron y no se han inscrito" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-2 text-sm font-semibold">Clases muestra del mes</h4>
          <div className="max-h-96 overflow-y-auto">{rows.map(r => <p key={r.id} className="flex justify-between border-b py-1 text-sm last:border-0"><span><PersonLink kind="student" id={r.student_id}>{r.students.full_name}</PersonLink></span>
            <span className="text-xs">{r.date} · {r.attended === null ? 'sin registrar' : r.attended ? 'vino' : 'no vino'}{r.students.kind === 'alumna' ? ' · ✅ inscrita' : ''}</span></p>)}
            {!rows.length && <p className="text-sm text-slate-400">Sin clases muestra.</p>}</div></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">¿Cómo se enteraron?</h4>
          <Bars rows={[...src.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }))} /></div>
      </div>
    </div>
  );
}

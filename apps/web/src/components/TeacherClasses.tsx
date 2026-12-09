import { useCallback, useEffect, useMemo, useState } from 'react';
import { PersonLink } from '../lib/person';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { usePersisted } from '../lib/usePersisted';
import { ModuleTabs, Modal } from './ui';
import { loadAttendance, addDays, type EmpLite } from '../lib/attendanceData';
import { numberedPeriods, useSchedules } from '../lib/payPeriods';
import { teacherReport, type Assignment, type ClassChange, type ClassResult, type TeacherSummary } from '@domain/teacher-classes';

// Clases de maestros: quién da cada clase, sus suplencias y su llegada contra el checador (checadas ya revisadas).
const field = 'rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand';
const btn = 'rounded-xl bg-brand px-4 py-2 text-sm font-medium text-white shadow-sm disabled:opacity-50';
const WD = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const dm = (iso: string) => `${WD[new Date(iso + 'T12:00:00Z').getUTCDay()]} ${+iso.slice(8)}/${+iso.slice(5, 7)}`;
interface Cls { id: string; activity: string; start_time: string; end_time: string; is_active: boolean }
interface Emp { id: string; full_name: string; company_id: string; state: string; department_id: string | null; departments: { name: string } | null }
interface CT { id: string; class_id: string; employee_id: string; weekdays: number[]; role: 'titular' | 'apoyo'; from_date: string; to_date: string | null }
interface CC { id: string; class_id: string; date: string; kind: 'suplencia' | 'no_hubo'; employee_id: string | null; substitute_id: string | null; reason: string; author_name: string | null; cancelled_at: string | null }

export default function TeacherClasses() {
  const { companyId, companies, can } = useAuth();
  const [co, setCo] = usePersisted('maestros.sucursal', companyId !== 'all' ? companyId : companies[0]?.id ?? '');
  useEffect(() => { if (companyId !== 'all') setCo(companyId); }, [companyId, setCo]);
  const [tab, setTab] = usePersisted('maestros.tab', 'llegadas');
  const [classes, setClasses] = useState<Cls[]>([]); const [emps, setEmps] = useState<Emp[]>([]); const [cts, setCts] = useState<CT[]>([]); const [ccs, setCcs] = useState<CC[]>([]);
  const canEdit = can('students', 'configure') || can('payroll_hours', 'edit');
  const load = useCallback(async () => {
    if (!co) return;
    const [c, e] = await Promise.all([supabase.from('class_groups').select('id,activity,start_time,end_time,is_active').eq('company_id', co).order('activity').order('start_time'),
      supabase.from('employees').select('id,full_name,company_id,state,department_id,departments(name)').eq('company_id', co).eq('state', 'activo').order('full_name')]);
    const cl = (c.data as Cls[]) ?? []; setClasses(cl); setEmps((e.data as unknown as Emp[]) ?? []);
    const ids = cl.map(x => x.id);
    const [t, ch] = ids.length ? await Promise.all([supabase.from('class_teachers').select('*').in('class_id', ids).order('from_date'),
      supabase.from('class_changes').select('*').in('class_id', ids).order('date', { ascending: false })]) : [{ data: [] }, { data: [] }];
    setCts((t.data as CT[]) ?? []); setCcs((ch.data as CC[]) ?? []);
  }, [co]);
  useEffect(() => { load(); }, [load]);
  const tabs: [string, string][] = [['llegadas', 'Llegada a sus clases'], ['asignacion', 'Quién da cada clase'], ['cambios', 'Suplencias y días sin clase']];
  return (
    <div className="space-y-4">
      <ModuleTabs id="maestros" tabs={tabs} value={tab} onChange={setTab} right={
        <select className={field} value={co} onChange={e => setCo(e.target.value)}>{companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}</select>} />
      {co && tab === 'llegadas' && <Arrivals co={co} classes={classes} emps={emps} cts={cts} ccs={ccs} />}
      {co && tab === 'asignacion' && <Assign classes={classes} emps={emps} cts={cts} canEdit={canEdit} onChanged={load} />}
      {co && tab === 'cambios' && <Changes classes={classes} emps={emps} cts={cts} ccs={ccs} canEdit={canEdit} onChanged={load} />}
    </div>
  );
}

const toAssign = (ct: CT, c: Cls | undefined): Assignment => ({ classId: ct.class_id, activity: c?.activity ?? '—', start: c?.start_time ?? '00:00', end: c?.end_time ?? '00:00',
  weekdays: ct.weekdays, from: ct.from_date, to: ct.to_date, role: ct.role });

// ---------------------------------------------------------------- Llegadas por nómina
function Arrivals({ co, classes, emps, cts, ccs }: { co: string; classes: Cls[]; emps: Emp[]; cts: CT[]; ccs: CC[] }) {
  const t = todayMx(); const scheds = useSchedules(co);
  const periods = useMemo(() => numberedPeriods(scheds, { id: '', department_id: null, group_id: null }, addDays(t, -150), addDays(t, 20)), [scheds, t]);
  const [sel, setSel] = useState(''); const cur = periods.find(p => p.start === sel) ?? periods.find(p => p.payDate >= t) ?? periods.at(-1);
  const [rows, setRows] = useState<{ emp: Emp; classes: ClassResult[]; summary: TeacherSummary }[] | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null); const [lists, setLists] = useState<Record<string, number>>({});
  const changes: ClassChange[] = ccs.filter(c => !c.cancelled_at).map(c => ({ classId: c.class_id, date: c.date, kind: c.kind, employeeId: c.employee_id, substituteId: c.substitute_id, reason: c.reason }));
  useEffect(() => {
    if (!cur) return; setRows(null); setMsg(null);
    const teacherIds = [...new Set([...cts.map(x => x.employee_id), ...ccs.filter(c => c.substitute_id).map(c => c.substitute_id!)])];
    const list = emps.filter(e => teacherIds.includes(e.id));
    if (!list.length) { setRows([]); return; }
    (async () => {
      const [att, tol, roll] = await Promise.all([
        loadAttendance(co, list.map(e => ({ id: e.id, full_name: e.full_name, company_id: e.company_id, state: e.state, department_id: e.department_id ?? undefined })) as EmpLite[], cur.start, cur.end),
        supabase.from('companies').select('late_tolerance_min').eq('id', co).single(),
        supabase.from('student_attendance_latest').select('class_id,date,arrival').eq('annulled', false).in('class_id', classes.map(c => c.id)).gte('date', cur.start).lte('date', cur.end)]);
      const tl = (tol.data as { late_tolerance_min: number } | null)?.late_tolerance_min ?? 5;
      const lc: Record<string, number> = {}; for (const r of (roll.data ?? []) as { class_id: string; date: string; arrival: string | null }[]) if (r.arrival) lc[`${r.class_id}|${r.date}`] = (lc[`${r.class_id}|${r.date}`] ?? 0) + 1;
      setLists(lc);
      setRows(list.map(e => {
        const a = att.find(x => x.emp.id === e.id);
        const mine = cts.filter(x => x.employee_id === e.id).map(x => toAssign(x, classes.find(c => c.id === x.class_id)));
        const covers = ccs.filter(c => !c.cancelled_at && c.kind === 'suplencia' && c.substitute_id === e.id).map(c => {
          const k = classes.find(x => x.id === c.class_id);
          return { classId: c.class_id, activity: k?.activity ?? '—', start: k?.start_time ?? '00:00', end: k?.end_time ?? '00:00', weekdays: [], from: c.date, to: c.date, role: 'titular' as const, date: c.date };
        });
        const r = teacherReport({ employeeId: e.id, from: cur.start, to: cur.end, today: t, assignments: mine, covers, changes, toleranceMin: tl,
          days: (a?.days ?? []).map(d => ({ date: d.date, punches: d.punches, excused: d.excused })) });
        return { emp: e, ...r };
      }).sort((x, y) => y.summary.late + y.summary.missed - (x.summary.late + x.summary.missed)));
    })().catch(e => setMsg((e as Error).message));
  }, [cur?.start, co, cts, ccs, classes, emps]); // eslint-disable-line react-hooks/exhaustive-deps
  const det = rows?.find(r => r.emp.id === open);
  const ST: Record<string, [string, string]> = { a_tiempo: ['A tiempo', 'text-green-700'], tarde: ['Tarde', 'bg-amber-100 text-amber-800'], no_llego: ['No llegó', 'bg-red-100 text-red-700'],
    justificada: ['Justificada', 'text-slate-500'], suplida: ['La dio otra persona', 'text-slate-500'], no_hubo: ['No hubo clase', 'text-slate-400'] };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2 rounded-xl bg-white p-3 shadow-sm">
        <label className="text-xs">Nómina<select className={`${field} block`} value={cur?.start ?? ''} onChange={e => setSel(e.target.value)}>
          {[...periods].reverse().map(p => <option key={p.start} value={p.start}>{p.text}</option>)}</select></label>
        <p className="text-xs text-slate-500">Se compara la primera checada del día (ya revisada en Asistencia) con la hora de cada clase que le toca, con la tolerancia de la sucursal. Los días que aún no pasan no cuentan.</p>
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {!rows ? <p className="text-sm text-slate-400">Calculando…</p> : !rows.length ? <p className="rounded-2xl border border-dashed bg-white p-6 text-center text-sm text-slate-500">Todavía no hay maestros asignados a clases. Empieza en "Quién da cada clase".</p> :
        <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Maestro</th><th className="px-3 py-2 text-right">Le tocaban</th><th className="px-3 py-2 text-right">Dio</th>
            <th className="px-3 py-2 text-right">A tiempo</th><th className="px-3 py-2 text-right">Tarde</th><th className="px-3 py-2 text-right">No llegó</th><th className="px-3 py-2 text-right">Suplencias</th></tr></thead>
          <tbody>{rows.map(({ emp, summary: s }) => <tr key={emp.id} className="border-t hover:bg-slate-50">
            <td className="px-3 py-1.5"><button className="font-medium text-brand hover:underline" onClick={() => setOpen(emp.id)}>{emp.full_name}</button> <PersonLink kind="employee" id={emp.id} className="ml-1 text-xs text-slate-400">👤</PersonLink></td>
            <td className="px-3 py-1.5 text-right">{s.scheduled}{s.covered ? <span className="block text-xs text-slate-400">{s.covered} las dio otra persona</span> : null}</td>
            <td className="px-3 py-1.5 text-right">{s.given}</td><td className="px-3 py-1.5 text-right text-green-700">{s.onTime}</td>
            <td className="px-3 py-1.5 text-right">{s.late ? <span className="rounded bg-amber-100 px-1.5 text-amber-800">{s.late} · {s.lateMin} min</span> : 0}</td>
            <td className="px-3 py-1.5 text-right">{s.missed ? <span className="rounded bg-red-100 px-1.5 text-red-700">{s.missed}</span> : 0}{s.excused ? <span className="block text-xs text-slate-400">{s.excused} justificadas</span> : null}</td>
            <td className="px-3 py-1.5 text-right">{s.subsGiven || '—'}</td></tr>)}</tbody></table></div>}
      {det && <Modal title={`${det.emp.full_name} · ${cur?.label}`} onClose={() => setOpen(null)}>
        <table className="w-full text-sm"><thead className="text-left text-xs uppercase text-slate-500"><tr><th className="py-1">Día</th><th>Clase</th><th>Llegó</th><th>Situación</th><th className="text-right">Lista</th></tr></thead>
          <tbody>{det.classes.map((c, i) => <tr key={i} className="border-t">
            <td className="py-1">{dm(c.date)}</td><td>{c.activity} {c.start}–{c.end}{c.role === 'apoyo' && <span className="ml-1 text-xs text-slate-400">(apoyo)</span>}{c.substitute && <span className="ml-1 rounded bg-sky-100 px-1 text-xs text-sky-700">suplencia</span>}</td>
            <td>{c.arrival ?? '—'}</td>
            <td><span className={`rounded px-1.5 ${ST[c.status][1]}`}>{ST[c.status][0]}{c.status === 'tarde' ? ` ${c.lateMin} min` : ''}</span>{c.note && <span className="ml-1 text-xs text-slate-500">{c.note}</span>}</td>
            <td className="text-right text-xs text-slate-500">{lists[`${c.classId}|${c.date}`] ? `${lists[`${c.classId}|${c.date}`]} alumnas` : c.status === 'no_hubo' || c.status === 'suplida' ? '' : 'sin lista'}</td></tr>)}
            {!det.classes.length && <tr><td colSpan={5} className="py-4 text-center text-slate-400">Sin clases en esta nómina.</td></tr>}</tbody></table>
        <p className="mt-2 text-xs text-slate-500">"Lista" es cuántas alumnas registraron asistencia en esa clase: sirve de doble chequeo de que la clase sí se dio. Para corregir una checada o justificar un día, ve a Asistencia (checador).</p>
      </Modal>}
    </div>
  );
}

// ---------------------------------------------------------------- Quién da cada clase
function Assign({ classes, emps, cts, canEdit, onChanged }: { classes: Cls[]; emps: Emp[]; cts: CT[]; canEdit: boolean; onChanged: () => void }) {
  const t = todayMx(); const [msg, setMsg] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null); const [f, setF] = useState({ employee_id: '', weekdays: [] as number[], role: 'titular', from: t });
  const active = (x: CT) => !x.to_date || x.to_date >= t;
  const coaches = [...emps].sort((a, b) => (/coach|maestr/i.test(b.departments?.name ?? '') ? 1 : 0) - (/coach|maestr/i.test(a.departments?.name ?? '') ? 1 : 0) || a.full_name.localeCompare(b.full_name));
  const name = (id: string) => emps.find(e => e.id === id)?.full_name ?? '(ya no está activo)';
  async function add(classId: string) {
    setMsg(null); if (!f.employee_id || !f.weekdays.length) return setMsg('Elige al maestro y sus días.');
    const { error } = await supabase.from('class_teachers').insert({ class_id: classId, employee_id: f.employee_id, weekdays: [...f.weekdays].sort(), role: f.role, from_date: f.from });
    if (error) return setMsg(error.message); setAdding(null); setF({ employee_id: '', weekdays: [], role: 'titular', from: t }); onChanged();
  }
  async function end(x: CT) {
    const d = prompt(`¿Último día que ${name(x.employee_id)} da esta clase? (AAAA-MM-DD)`, t); if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    const { error } = await supabase.from('class_teachers').update({ to_date: d < x.from_date ? x.from_date : d }).eq('id', x.id); if (error) setMsg(error.message); else onChanged();
  }
  return (
    <div className="space-y-3">
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <div className="grid gap-3 md:grid-cols-2">{classes.filter(c => c.is_active).map(c => { const mine = cts.filter(x => x.class_id === c.id && active(x)); return (
        <div key={c.id} className={`space-y-2 rounded-2xl bg-white p-3 shadow-sm ${mine.length ? '' : 'ring-1 ring-amber-300'}`}>
          <div className="flex items-baseline gap-2"><b>{c.activity}</b><span className="text-xs text-slate-500">{c.start_time}–{c.end_time}</span>
            {!mine.length && <span className="text-xs text-amber-700">sin maestro</span>}
            {canEdit && adding !== c.id && <button className="ml-auto text-xs text-brand" onClick={() => setAdding(c.id)}>+ Asignar</button>}</div>
          {mine.map(x => <p key={x.id} className="flex flex-wrap items-center gap-2 text-sm">👤 <PersonLink kind="employee" id={x.employee_id}>{name(x.employee_id)}</PersonLink><span className="text-xs text-slate-500">{x.weekdays.map(d => WD[d]).join(', ')}{x.role === 'apoyo' ? ' · apoyo' : ''} · desde {x.from_date}{x.to_date ? ` hasta ${x.to_date}` : ''}</span>
            {canEdit && <button className="ml-auto text-xs text-slate-500 hover:text-red-600" onClick={() => end(x)}>Ya no la da</button>}</p>)}
          {adding === c.id && <div className="space-y-2 rounded-xl border p-2 text-sm">
            <select className={`${field} w-full`} value={f.employee_id} onChange={e => setF({ ...f, employee_id: e.target.value })}><option value="">Maestro…</option>
              {coaches.map(e => <option key={e.id} value={e.id}>{e.full_name}{e.departments?.name ? ` · ${e.departments.name}` : ''}</option>)}</select>
            <div className="flex flex-wrap gap-1">{[1, 2, 3, 4, 5, 6, 0].map(d => <button key={d} type="button" onClick={() => setF({ ...f, weekdays: f.weekdays.includes(d) ? f.weekdays.filter(x => x !== d) : [...f.weekdays, d] })}
              className={`rounded-lg border px-2 py-1 text-xs ${f.weekdays.includes(d) ? 'bg-brand text-white' : ''}`}>{WD[d]}</button>)}</div>
            <div className="flex flex-wrap items-center gap-2"><select className={field} value={f.role} onChange={e => setF({ ...f, role: e.target.value })}><option value="titular">Titular</option><option value="apoyo">Apoyo</option></select>
              <label className="text-xs">Desde<input type="date" className={`${field} ml-1`} value={f.from} onChange={e => setF({ ...f, from: e.target.value })} /></label>
              <button className={btn} onClick={() => add(c.id)}>Guardar</button><button className="text-sm text-slate-500" onClick={() => setAdding(null)}>Cancelar</button></div>
          </div>}
        </div>); })}</div>
      {!classes.length && <p className="rounded-2xl border border-dashed bg-white p-6 text-center text-sm text-slate-500">No hay clases en esta sucursal. Se crean en Alumnas → ⚙️ Clases o al importar la lista de EVO.</p>}
      <p className="text-xs text-slate-500">Si una clase la dan dos personas, asigna a las dos (una como apoyo). Cuando alguien deja una clase se pone su último día: no se borra, para que los reportes anteriores sigan igual.</p>
    </div>
  );
}

// ---------------------------------------------------------------- Suplencias y días sin clase
function Changes({ classes, emps, cts, ccs, canEdit, onChanged }: { classes: Cls[]; emps: Emp[]; cts: CT[]; ccs: CC[]; canEdit: boolean; onChanged: () => void }) {
  const t = todayMx(); const [msg, setMsg] = useState<string | null>(null);
  const [f, setF] = useState({ kind: 'suplencia', class_id: '', date: t, substitute_id: '', reason: '' });
  const name = (id: string | null) => emps.find(e => e.id === id)?.full_name ?? '—';
  const cls = (id: string) => classes.find(c => c.id === id);
  const wd = new Date(f.date + 'T12:00:00Z').getUTCDay();
  const titular = cts.find(x => x.class_id === f.class_id && x.weekdays.includes(wd) && x.from_date <= f.date && (!x.to_date || x.to_date >= f.date) && x.role === 'titular');
  async function save(e: React.FormEvent) {
    e.preventDefault(); setMsg(null);
    const { error } = await supabase.from('class_changes').insert({ class_id: f.class_id, date: f.date, kind: f.kind, employee_id: titular?.employee_id ?? null,
      substitute_id: f.kind === 'suplencia' ? f.substitute_id || null : null, reason: f.reason.trim() });
    if (error) return setMsg(error.message); setF({ ...f, reason: '', substitute_id: '' }); onChanged();
  }
  async function cancel(c: CC) { if (!confirm('¿Cancelar este registro?')) return; const { error } = await supabase.from('class_changes').update({ cancelled_at: new Date().toISOString() }).eq('id', c.id); if (error) setMsg(error.message); else onChanged(); }
  return (
    <div className="space-y-3">
      {canEdit && <form onSubmit={save} className="flex flex-wrap items-end gap-2 rounded-2xl bg-white p-3 shadow-sm">
        <div className="inline-flex overflow-hidden rounded-xl border">{[['suplencia', 'Suplencia'], ['no_hubo', 'No hubo clase']].map(([k, l]) =>
          <button type="button" key={k} onClick={() => setF({ ...f, kind: k })} className={`px-3 py-2 text-sm ${f.kind === k ? 'bg-brand text-white' : ''}`}>{l}</button>)}</div>
        <label className="text-xs">Clase<select required className={`${field} block`} value={f.class_id} onChange={e => setF({ ...f, class_id: e.target.value })}><option value="">Elige…</option>
          {classes.filter(c => c.is_active).map(c => <option key={c.id} value={c.id}>{c.activity} {c.start_time}</option>)}</select></label>
        <label className="text-xs">Día<input type="date" required className={`${field} block`} value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></label>
        {f.kind === 'suplencia' && <label className="text-xs">La dio<select required className={`${field} block`} value={f.substitute_id} onChange={e => setF({ ...f, substitute_id: e.target.value })}><option value="">Quién…</option>
          {emps.filter(e => e.id !== titular?.employee_id).map(e => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select></label>}
        <label className="grow text-xs">Motivo<input required minLength={3} className={`${field} block w-full`} placeholder={f.kind === 'suplencia' ? 'Cita médica, permiso…' : 'Festivo, Festival, mantenimiento…'} value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></label>
        <button className={btn}>Registrar</button>
        {f.class_id && <p className="w-full text-xs text-slate-500">{titular ? `Le tocaba a ${name(titular.employee_id)}.` : 'Ese día la clase no tiene titular asignado.'}{f.kind === 'suplencia' ? ' A quien la dio se le cuenta como clase dada (suplencia).' : ' Ese día no cuenta para nadie.'}</p>}
      </form>}
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Día</th><th className="px-3 py-2">Clase</th><th className="px-3 py-2">Qué pasó</th><th className="px-3 py-2">Motivo</th><th className="px-3 py-2"></th></tr></thead>
        <tbody>{ccs.map(c => <tr key={c.id} className={`border-t ${c.cancelled_at ? 'text-slate-400 line-through' : ''}`}>
          <td className="px-3 py-1.5">{dm(c.date)}</td><td className="px-3 py-1.5">{cls(c.class_id)?.activity} {cls(c.class_id)?.start_time}</td>
          <td className="px-3 py-1.5">{c.kind === 'no_hubo' ? 'No hubo clase' : `La dio ${name(c.substitute_id)}${c.employee_id ? ` en lugar de ${name(c.employee_id)}` : ''}`}</td>
          <td className="px-3 py-1.5 text-xs">{c.reason} <span className="text-slate-400">· {c.author_name}</span></td>
          <td className="px-3 py-1.5 text-right">{canEdit && !c.cancelled_at && <button className="text-xs text-slate-500 hover:text-red-600" onClick={() => cancel(c)}>Cancelar</button>}</td></tr>)}
          {!ccs.length && <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-400">Sin suplencias ni días sin clase.</td></tr>}</tbody></table></div>
    </div>
  );
}

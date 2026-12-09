import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import type { StuFull } from './StudentProfile';

// Embudo de prospectos: nuevo → contactado → clase muestra → inscrita (o perdido, con motivo).
const STAGES: [string, string, string][] = [['nuevo', 'Nuevos', 'bg-slate-100'], ['contactado', 'Contactados', 'bg-sky-50'], ['clase_muestra', 'Clase muestra', 'bg-purple-50'],
  ['inscrita', 'Inscritas', 'bg-green-50'], ['perdido', 'Perdidos', 'bg-red-50']];
const LOST = ['Precio', 'Horario', 'Distancia', 'No contestó', 'Eligió otra escuela', 'No le gustó la clase', 'Otro'];
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

export default function ProspectFunnel({ students, canEdit, onOpen, onChanged }: { students: StuFull[]; canEdit: boolean; onOpen: (s: StuFull) => void; onChanged: () => void }) {
  const t = todayMx(); const since = new Date(Date.now() - 90 * 86400000).toLocaleDateString('en-CA');
  const [trials, setTrials] = useState<Record<string, string>>({}); const [msg, setMsg] = useState<string | null>(null); const [q, setQ] = useState('');
  const list = useMemo(() => students.filter(s => (s.kind === 'prospecto' || (s.prospect_stage === 'inscrita' && (s.became_student_on ?? '') >= since))
    && (!q || s.full_name.toLowerCase().includes(q.toLowerCase()))), [students, q, since]);
  useEffect(() => {
    const ids = list.map(s => s.id); if (!ids.length) return;
    supabase.from('trial_classes').select('student_id,date').in('student_id', ids.slice(0, 500)).is('cancelled_at', null).order('date').then(r => {
      const m: Record<string, string> = {}; for (const x of (r.data ?? []) as { student_id: string; date: string }[]) m[x.student_id] = x.date; setTrials(m);
    });
  }, [list.map(s => s.id).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const stageOf = (s: StuFull) => s.kind === 'alumna' ? 'inscrita' : s.prospect_stage ?? (trials[s.id] ? 'clase_muestra' : 'nuevo');
  async function move(s: StuFull, stage: string) {
    setMsg(null);
    let lost: string | null = null;
    if (stage === 'perdido') { lost = prompt(`¿Por qué no se inscribió ${s.full_name}? (${LOST.join(', ')})`, LOST[0]); if (!lost) return; }
    if (stage === 'inscrita' && !confirm(`¿Inscribir a ${s.full_name} como alumna? Después asígnale plan y grupo en su ficha.`)) return;
    const patch: Record<string, unknown> = { prospect_stage: stage, lost_reason: stage === 'perdido' ? lost : null };
    if (stage === 'inscrita') { patch.kind = 'alumna'; patch.became_student_on = t; }
    const { error } = await supabase.from('students').update(patch).eq('id', s.id);
    if (error) setMsg(error.message); else onChanged();
  }
  async function nextContact(s: StuFull, d: string) { const { error } = await supabase.from('students').update({ next_contact_on: d || null }).eq('id', s.id); if (error) setMsg(error.message); else onChanged(); }
  const counts = STAGES.map(([k]) => list.filter(s => stageOf(s) === k).length);
  const total = list.length, won = counts[3];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <input className="rounded-xl border border-slate-200 px-3 py-2 text-sm" placeholder="Buscar" value={q} onChange={e => setQ(e.target.value)} />
        <p className="text-sm text-slate-600">{total} prospectos (últimos 90 días) · conversión <b>{total ? `${Math.round((won / total) * 100)} %` : '—'}</b>
          {list.filter(s => s.next_contact_on && s.next_contact_on <= t && s.kind === 'prospecto').length > 0 && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
            {list.filter(s => s.next_contact_on && s.next_contact_on <= t && s.kind === 'prospecto').length} por llamar hoy</span>}</p>
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <div className="no-scrollbar flex gap-3 overflow-x-auto pb-2 lg:grid lg:grid-cols-5">
        {STAGES.map(([k, l, bg], i) => <div key={k} className={`w-64 shrink-0 space-y-2 rounded-2xl p-2 lg:w-auto ${bg}`}>
          <p className="px-1 text-sm font-semibold">{l} <span className="font-normal text-slate-500">{counts[i]}</span></p>
          {list.filter(s => stageOf(s) === k).map(s => <div key={s.id} className="space-y-1 rounded-xl bg-white p-2 text-sm shadow-sm">
            <button className="text-left font-medium hover:text-brand hover:underline" onClick={() => onOpen(s)}>{s.full_name}</button>
            <p className="text-xs text-slate-500">{[s.source, s.guardian_phone || s.phone, trials[s.id] && `muestra ${trials[s.id]}`].filter(Boolean).join(' · ')}</p>
            {k === 'perdido' && s.lost_reason && <p className="text-xs text-red-700">{s.lost_reason}</p>}
            {canEdit && k !== 'inscrita' && <div className="flex flex-wrap items-center gap-1 text-xs">
              <select className="rounded border px-1 py-0.5" value={k} onChange={e => move(s, e.target.value)}>{STAGES.map(([kk, ll]) => <option key={kk} value={kk}>{ll}</option>)}</select>
              {k !== 'perdido' && <input type="date" title="Próximo contacto" className={`rounded border px-1 py-0.5 ${s.next_contact_on && s.next_contact_on <= t ? 'border-amber-400 bg-amber-50' : ''}`}
                value={s.next_contact_on ?? ''} onChange={e => nextContact(s, e.target.value)} />}</div>}
          </div>)}
        </div>)}
      </div>
      <p className="text-xs text-slate-500">Los prospectos se dan de alta en Alumnas → + Nueva (como prospecto) con su clase muestra. Al pasar a "Inscritas" se vuelven alumnas; luego asígnales plan y grupo desde su ficha.</p>
    </div>
  );
}

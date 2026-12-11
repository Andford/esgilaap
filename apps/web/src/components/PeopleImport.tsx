import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';

// Importar de EVO (o cualquier Excel/CSV): bajas, prospectos o la lista de activas para depurar.
// Nunca duplica: reconoce por ID de EVO, y si no hay, por nombre + teléfono o fecha de nacimiento.
type Kind = 'bajas' | 'prospectos' | 'activas';
interface Row { evo_id: string; name: string; phone: string; email: string; birth: string; date: string; reason: string; source: string; guardian: string }
interface Res { coinciden: number; nuevas: number; bajas: number; reactivadas: number; repetidas: number; sin_lista: number; activas_antes: number; ejemplos: { name: string; action: string }[] }
const field = 'rounded-lg border border-slate-200 px-2 py-1.5 text-sm';
const KINDS: [Kind, string, string][] = [
  ['bajas', 'Bajas', 'Las que coinciden se dan de baja con su fecha y motivo. Las que no existen se agregan ya como baja, para tener el historial.'],
  ['prospectos', 'Prospectos', 'Solo se agregan las que no existen. Si ya es alumna o prospecto, no se duplica (solo se completan datos vacíos).'],
  ['activas', 'Lista de activas (depurar)', 'Sube la lista de clientas activas de EVO. Las que vengan quedan activas; puedes dar de baja a las que no aparezcan.'],
];

function toISO(v: unknown): string {
  if (v instanceof Date && !isNaN(v.getTime())) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
  const s = String(v ?? '').trim(); let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/); if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}
export function parsePeople(rows: unknown[][]): Row[] {
  const hi = rows.findIndex(r => r.some(c => /nombre|cliente|alumn/i.test(String(c ?? ''))));
  if (hi < 0) throw new Error('No encontré la columna de nombre. El archivo debe tener encabezados (Nombre, ID, Teléfono…).');
  const h = rows[hi].map(c => String(c ?? '').toLowerCase().trim());
  const col = (re: RegExp, not?: RegExp) => h.findIndex(x => re.test(x) && !(not && not.test(x)));
  const cName = col(/^nombre|cliente|alumn/, /usuario|vendedor|instructor|responsable|tutor|padre|madre/), cLast = col(/apellido/);
  const cId = col(/^id\b|c[oó]digo|matr[ií]cula|^id cliente|n[uú]mero de cliente/), cPh = col(/celular|tel[eé]fono|m[oó]vil|whats/);
  const cMail = col(/correo|e-?mail/), cBirth = col(/nacimiento|cumplea/), cDate = col(/fecha de baja|baja|cancelaci|fecha de registro|registro|alta|fecha/, /nacimiento/);
  const cReason = col(/motivo|raz[oó]n|observaci|comentario/), cSrc = col(/origen|medio|c[oó]mo se enter|fuente/), cGuard = col(/tutor|padre|madre|responsable/);
  const v = (r: unknown[], i: number) => i >= 0 ? String(r[i] ?? '').trim() : '';
  return rows.slice(hi + 1).map(r => ({
    evo_id: v(r, cId).replace(/\.0$/, ''), name: [v(r, cName), v(r, cLast)].filter(Boolean).join(' ').replace(/\s+/g, ' '),
    phone: v(r, cPh), email: v(r, cMail), birth: cBirth >= 0 ? toISO(r[cBirth]) : '', date: cDate >= 0 ? toISO(r[cDate]) : '',
    reason: v(r, cReason), source: v(r, cSrc), guardian: v(r, cGuard),
  })).filter(x => x.name.length > 2);
}

export default function PeopleImport({ onDone }: { onDone: () => void }) {
  const { companies, companyId } = useAuth();
  const [kind, setKind] = useState<Kind>('bajas'); const [co, setCo] = useState(companyId !== 'all' ? companyId : '');
  const [rows, setRows] = useState<Row[] | null>(null); const [file, setFile] = useState(''); const [missing, setMissing] = useState(false);
  const [res, setRes] = useState<Res | null>(null); const [done, setDone] = useState<Res | null>(null); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);

  async function read(f: File) {
    setMsg(null); setRes(null); setDone(null); setFile(f.name);
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.read(await f.arrayBuffer(), { cellDates: true });
      const all: Row[] = [];
      for (const n of wb.SheetNames) { try { all.push(...parsePeople(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[n], { header: 1, raw: true, defval: null }))); } catch { /* hoja sin datos */ } }
      if (!all.length) throw new Error('No encontré nombres en el archivo.');
      setRows(all);
    } catch (e) { setRows(null); setMsg((e as Error).message); }
  }
  async function run(dry: boolean) {
    if (!rows || !co) return; setBusy(true); setMsg(null);
    const { data, error } = await supabase.rpc('import_people', { p_company: co, p_kind: kind, p_rows: rows, p_deactivate_missing: kind === 'activas' && missing, p_dry: dry });
    setBusy(false); if (error) return setMsg(error.message);
    if (dry) setRes(data as Res); else { setDone(data as Res); setRes(null); setRows(null); onDone(); }
  }
  const act: Record<string, string> = { baja: 'se da de baja', nueva: 'se agrega', reactivar: 'se reactiva' };
  return (
    <div className="space-y-3">
      <div className="space-y-3 rounded-xl bg-white p-4 shadow-sm">
        <div className="flex flex-wrap gap-2">{KINDS.map(([k, l]) => <button key={k} onClick={() => { setKind(k); setRes(null); }}
          className={`rounded-xl px-3 py-1.5 text-sm ${kind === k ? 'bg-brand text-white' : 'border'}`}>{l}</button>)}</div>
        <p className="text-sm text-slate-600">{KINDS.find(k => k[0] === kind)![2]}</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs">Sucursal<select className={`${field} block`} value={co} onChange={e => { setCo(e.target.value); setRes(null); }}>
            <option value="">Elige…</option>{companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}</select></label>
          <label className="cursor-pointer rounded-lg border px-3 py-2 text-sm">📄 Elegir archivo (Excel o CSV)<input type="file" accept=".xls,.xlsx,.csv" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) read(f); e.target.value = ''; }} /></label>
          {kind === 'activas' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={missing} onChange={e => { setMissing(e.target.checked); setRes(null); }} /> Dar de baja a las activas que no vengan en la lista</label>}
        </div>
        <p className="text-xs text-slate-500">En EVO: Clientes → filtra por estado (Inactivos, Prospectos o Activos) → Exportar a Excel. Columnas que se leen: ID, Nombre (y Apellidos), Teléfono/Celular, Correo, Nacimiento, Fecha (de baja o registro), Motivo, Origen y Tutor.</p>
      </div>
      {rows && <div className="space-y-2 rounded-xl bg-white p-4 text-sm shadow-sm">
        <p><b>{file}</b>: {rows.length} personas. Ejemplo: {rows.slice(0, 3).map(r => `${r.name}${r.evo_id ? ` (ID ${r.evo_id})` : ''}`).join(', ')}…</p>
        {!res && <button className="rounded-lg bg-brand px-4 py-2 text-white disabled:opacity-50" disabled={!co || busy} onClick={() => run(true)}>{busy ? 'Revisando…' : 'Ver qué va a pasar'}</button>}
        {res && <div className="space-y-2 rounded-lg bg-slate-50 p-3">
          <p>Ya existen <b>{res.coinciden}</b> · nuevas <b>{res.nuevas}</b>{kind === 'bajas' ? <> · se dan de baja <b>{res.bajas}</b></> : null}
            {kind === 'activas' ? <> · se reactivan <b>{res.reactivadas}</b>{missing ? <> · se dan de baja por no estar en la lista <b className="text-red-700">{res.sin_lista}</b></> : null}</> : null}
            {res.repetidas ? ` · ${res.repetidas} repetidas en el archivo` : ''}</p>
          {kind === 'activas' && <p className="text-slate-600">Hoy hay {res.activas_antes} alumnas activas; después quedarían {res.activas_antes - (missing ? res.sin_lista : 0) + res.reactivadas + res.nuevas}.</p>}
          {res.ejemplos.length > 0 && <p className="text-xs text-slate-500">Ejemplos: {res.ejemplos.map(e => `${e.name} (${act[e.action] ?? e.action})`).join(', ')}</p>}
          <button className="rounded-lg bg-brand px-4 py-2 text-white disabled:opacity-50" disabled={busy} onClick={() => run(false)}>{busy ? 'Importando…' : 'Confirmar e importar'}</button>
        </div>}
      </div>}
      {done && <p className="rounded-xl bg-green-50 p-3 text-sm text-green-800">Listo: {done.nuevas} nuevas, {done.bajas + done.sin_lista} bajas, {done.reactivadas} reactivadas, {done.coinciden} ya existían. Todo queda en el historial de cada alumna.</p>}
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { supabase } from '../lib/supabase';
import { formatMXN } from '../lib/money';
import { useAuth } from '../lib/auth';
import { PersonLink } from '../lib/person';
import { Modal } from './ui';

// Conciliación bancaria: se sube el estado de cuenta (CSV o Excel del banco), se toman los depósitos y se ligan
// a los cobros por transferencia (mismo monto, fecha cercana) y por tarjeta (depósito de la terminal = cobros del día menos comisión).
const field = 'rounded-lg border border-slate-200 px-2 py-1 text-sm';
const btn = 'rounded-lg bg-brand px-3 py-1.5 text-sm text-white disabled:opacity-50';
const money = (c: number) => formatMXN(Math.round(c));
const DAY = 86400000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => iso(new Date(new Date(`${s}T12:00:00Z`).getTime() + n * DAY));
const diffDays = (a: string, b: string) => Math.round((new Date(`${a}T12:00:00Z`).getTime() - new Date(`${b}T12:00:00Z`).getTime()) / DAY);
const MAX_FEE = 0.06;          // comisión máxima que se acepta entre lo cobrado con tarjeta y lo depositado

interface Term { id: string; name: string; affiliation: string | null }
interface Mov { id: string; moved_on: string; description: string; reference: string; amount_cents: number; kind: string; terminal_id: string | null; status: string; note: string | null; matched_name: string | null }
interface Pay { id: string; amount_cents: number; paid_on: string; reference: string | null; kind: string; method: string; folio: number; customer: string; student_id: string | null; terminal_id: string | null }
interface Parsed { moved_on: string; description: string; reference: string; amount_cents: number }

// ---------- Lectura del estado de cuenta ----------
const MES: Record<string, number> = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12, jan: 1, apr: 4, aug: 8, dec: 12 };
function toDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) return iso(new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), 12)));
  if (typeof v === 'number' && v > 30000 && v < 80000) return iso(new Date(Date.UTC(1899, 11, 30) + v * DAY));
  const s = String(v ?? '').trim().toLowerCase(); if (!s) return null;
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/ ]([a-z]{3})[a-z]*\.?[-/ ](\d{2,4})/); if (m && MES[m[2]]) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${String(MES[m[2]]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/); if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;   // dd/mm/aaaa (formato de bancos en México)
  return null;
}
function toCents(v: unknown): number {
  if (typeof v === 'number') return Math.round(v * 100);
  const s = String(v ?? '').replace(/[$\s,]/g, '').replace(/^\((.*)\)$/, '-$1'); const n = Number(s);
  return isFinite(n) ? Math.round(n * 100) : 0;
}
export function parseStatement(rows: unknown[][]): Parsed[] {
  const hi = rows.findIndex(r => r.some(c => /fecha/i.test(String(c ?? ''))) && r.some(c => /importe|monto|abono|dep[oó]sito|cr[eé]dito|cargo|retiro/i.test(String(c ?? ''))));
  if (hi < 0) throw new Error('No encontré los encabezados (Fecha, Depósito/Abono o Importe). Exporta el estado de cuenta en Excel o CSV desde la banca en línea.');
  const h = rows[hi].map(c => String(c ?? '').toLowerCase());
  const col = (re: RegExp) => h.findIndex(x => re.test(x));
  const cDate = col(/fecha/), cDep = col(/dep[oó]sito|abono|cr[eé]dito|ingreso/), cWd = col(/retiro|cargo|d[eé]bito|egreso/), cAmt = col(/importe|monto/);
  const cDesc = col(/descrip|concepto|detalle|movimiento/), cRef = col(/referencia|rastreo|folio|autoriz/);
  const out: Parsed[] = [];
  for (const r of rows.slice(hi + 1)) {
    const d = toDate(r[cDate]); if (!d) continue;
    let amt = cDep >= 0 ? toCents(r[cDep]) : 0;
    if (cDep < 0 && cAmt >= 0) amt = toCents(r[cAmt]);                                 // una sola columna con signo
    if (cDep >= 0 && !amt && cAmt >= 0 && cWd < 0) amt = toCents(r[cAmt]);
    if (cWd >= 0 && toCents(r[cWd]) && !(cDep >= 0 && toCents(r[cDep]))) continue;       // es retiro
    if (amt <= 0) continue;
    out.push({ moved_on: d, amount_cents: amt, description: String(r[cDesc] ?? '').trim().slice(0, 300), reference: cRef >= 0 ? String(r[cRef] ?? '').trim().slice(0, 120) : '' });
  }
  return out;
}
const guessKind = (desc: string, terms: Term[]) => {
  const t = terms.find(x => x.affiliation && desc.includes(x.affiliation));
  if (t) return { kind: 'tarjeta', terminal_id: t.id };
  if (/tpv|terminal|vta\.? ?tarj|ventas? tarj|liquidaci|getnet|deposito tpv|abono tpv|amex|visa|master/i.test(desc)) return { kind: 'tarjeta', terminal_id: null };
  if (/spei|transf|tef|traspaso|interbancari|deposito de tercero|pago recibido/i.test(desc)) return { kind: 'transferencia', terminal_id: null };
  return { kind: 'otro', terminal_id: null };
};

// ---------- Sugerencias ----------
type Sug = { ids: string[]; label: string; exact: boolean };
function suggest(m: Mov, pays: Pay[], used: Set<string>): Sug | null {
  const free = pays.filter(p => !used.has(p.id));
  if (m.kind !== 'tarjeta') {
    const c = free.filter(p => p.kind === 'transferencia' && p.amount_cents === m.amount_cents && diffDays(m.moved_on, p.paid_on) >= -2 && diffDays(m.moved_on, p.paid_on) <= 4)
      .sort((a, b) => Math.abs(diffDays(m.moved_on, a.paid_on)) - Math.abs(diffDays(m.moved_on, b.paid_on)));
    if (!c.length) return null;
    const best = c.filter(p => p.paid_on === c[0].paid_on);
    return { ids: [c[0].id], label: `Folio ${c[0].folio} · ${c[0].customer} · ${c[0].paid_on}${best.length > 1 ? ` (hay ${best.length} iguales, revisa)` : ''}`, exact: best.length === 1 };
  }
  // Tarjeta: cobros de 1 a 4 días antes (o el mismo día), cuyo total menos la comisión dé el depósito.
  for (let back = 1; back <= 5; back++) {
    const day = addDays(m.moved_on, back === 5 ? 0 : -back);
    const set = free.filter(p => p.kind === 'tarjeta' && p.paid_on === day && (!m.terminal_id || !p.terminal_id || p.terminal_id === m.terminal_id));
    const tot = set.reduce((a, p) => a + p.amount_cents, 0);
    if (tot && m.amount_cents <= tot + 100 && m.amount_cents >= tot * (1 - MAX_FEE)) {
      const fee = tot - m.amount_cents;
      return { ids: set.map(p => p.id), label: `${set.length} cobros con tarjeta del ${day} · ${money(tot)} · comisión ${money(fee)} (${((fee / tot) * 100).toFixed(1)} %)`, exact: true };
    }
  }
  return null;
}

export default function BankReconcile({ co }: { co: string }) {
  const { can } = useAuth(); const canEdit = can('cashbox', 'configure');
  const [month, setMonth] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }).slice(0, 7));
  const [movs, setMovs] = useState<Mov[]>([]); const [pays, setPays] = useState<Pay[]>([]); const [links, setLinks] = useState<{ movement_id: string; sale_payment_id: string }[]>([]);
  const [terms, setTerms] = useState<Term[]>([]); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<'pendiente' | 'conciliado' | 'ignorado' | 'todos'>('pendiente'); const [pick, setPick] = useState<Mov | null>(null);
  const [preview, setPreview] = useState<{ file: string; rows: Parsed[] } | null>(null);
  const [account, setAccount] = useState(() => { try { return localStorage.getItem('conc.cuenta') ?? ''; } catch { return ''; } });
  const from = `${month}-01`, to = addDays(iso(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0, 12))), 0);

  const load = useCallback(async () => {
    setMsg(null);
    const [rm, rp, rt] = await Promise.all([
      supabase.from('bank_movements').select('id,moved_on,description,reference,amount_cents,kind,terminal_id,status,note,matched_name').eq('company_id', co).gte('moved_on', from).lte('moved_on', to).order('moved_on').limit(3000),
      supabase.from('sale_payments').select('id,amount_cents,paid_on,reference,payment_methods!inner(kind,name),sales!inner(company_id,folio,customer_name,student_id,cancelled_at,students(full_name))')
        .eq('sales.company_id', co).is('sales.cancelled_at', null).in('payment_methods.kind', ['transferencia', 'tarjeta']).gte('paid_on', addDays(from, -6)).lte('paid_on', to).is('evo_ref', null).limit(5000),
      supabase.from('card_terminals').select('id,name,affiliation').eq('company_id', co).eq('is_active', true),
    ]);
    if (rm.error || rp.error) return setMsg((rm.error ?? rp.error)!.message);
    type PR = { id: string; amount_cents: number; paid_on: string; reference: string | null; payment_methods: { kind: string; name: string }; sales: { folio: number; customer_name: string | null; student_id: string | null; students: { full_name: string } | null } };
    const pr = (rp.data as unknown as PR[]) ?? []; const ids = pr.map(p => p.id);
    const tmap = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 300) {
      const r = await supabase.from('proofs').select('target_id,terminal_id').eq('target', 'sale_payment').in('target_id', ids.slice(i, i + 300)).not('terminal_id', 'is', null).is('voided_at', null);
      for (const x of (r.data ?? []) as { target_id: string; terminal_id: string }[]) tmap.set(x.target_id, x.terminal_id);
    }
    const lk: { movement_id: string; sale_payment_id: string }[] = [];
    for (let i = 0; i < ids.length; i += 300) {
      const r = await supabase.from('bank_links').select('movement_id,sale_payment_id').in('sale_payment_id', ids.slice(i, i + 300)); lk.push(...((r.data ?? []) as typeof lk));
    }
    const mids = ((rm.data ?? []) as Mov[]).map(m => m.id);
    for (let i = 0; i < mids.length; i += 300) {   // ligados a cobros fuera del rango
      const r = await supabase.from('bank_links').select('movement_id,sale_payment_id').in('movement_id', mids.slice(i, i + 300));
      for (const x of (r.data ?? []) as typeof lk) if (!lk.some(y => y.sale_payment_id === x.sale_payment_id)) lk.push(x);
    }
    setMovs((rm.data as Mov[]) ?? []); setLinks(lk); setTerms((rt.data as Term[]) ?? []);
    setPays(pr.map(p => ({ id: p.id, amount_cents: Number(p.amount_cents), paid_on: p.paid_on, reference: p.reference, kind: p.payment_methods.kind, method: p.payment_methods.name,
      folio: p.sales.folio, customer: p.sales.students?.full_name ?? p.sales.customer_name ?? 'Mostrador', student_id: p.sales.student_id, terminal_id: tmap.get(p.id) ?? null })));
  }, [co, from, to]);
  useEffect(() => { load(); }, [load]);

  const used = useMemo(() => new Set(links.map(l => l.sale_payment_id)), [links]);
  const sugs = useMemo(() => {
    const taken = new Set(used); const out = new Map<string, Sug>();
    for (const m of movs.filter(x => x.status === 'pendiente')) { const s = suggest(m, pays, taken); if (s) { out.set(m.id, s); if (s.exact) s.ids.forEach(i => taken.add(i)); } }
    return out;
  }, [movs, pays, used]);
  const payById = useMemo(() => new Map(pays.map(p => [p.id, p])), [pays]);
  const linked = (mid: string) => links.filter(l => l.movement_id === mid).map(l => payById.get(l.sale_payment_id)).filter(Boolean) as Pay[];
  const notInBank = pays.filter(p => !used.has(p.id) && p.paid_on >= from && diffDays(iso(new Date()), p.paid_on) > 3);

  async function readFile(f: File) {
    setMsg(null);
    try {
      const wb = XLSX.read(await f.arrayBuffer(), { cellDates: true });
      const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null });
      const p = parseStatement(rows); if (!p.length) throw new Error('El archivo no tiene depósitos.');
      setPreview({ file: f.name, rows: p });
    } catch (e) { setMsg((e as Error).message); }
  }
  async function importIt() {
    if (!preview) return; if (!account.trim()) return setMsg('Escribe a qué cuenta pertenece el estado (ej. Santander Viñedos).');
    setBusy(true); setMsg(null);
    try { localStorage.setItem('conc.cuenta', account.trim()); } catch { /* sin almacenamiento */ }
    const st = await supabase.from('bank_statements').insert({ company_id: co, account_name: account.trim(), file_name: preview.file }).select('id').single();
    if (st.error) { setBusy(false); return setMsg(st.error.message); }
    const rows = preview.rows.map(r => ({ ...r, company_id: co, statement_id: st.data.id, ...guessKind(r.description, terms) }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await supabase.from('bank_movements').upsert(rows.slice(i, i + 500), { onConflict: 'company_id,moved_on,amount_cents,description,reference', ignoreDuplicates: true });
      if (error) { setBusy(false); return setMsg(error.message); }
    }
    setBusy(false); setPreview(null); setMonth(preview.rows.map(r => r.moved_on).sort().slice(-1)[0].slice(0, 7)); load();
  }
  async function link(m: Mov, ids: string[], note?: string) {
    const { error } = await supabase.rpc('bank_link', { p_movement: m.id, p_payments: ids, p_note: note ?? null });
    if (error) setMsg(error.message); else load();
  }
  async function acceptAll() {
    setBusy(true);
    for (const m of movs) { const s = sugs.get(m.id); if (m.status === 'pendiente' && s?.exact) { const { error } = await supabase.rpc('bank_link', { p_movement: m.id, p_payments: s.ids }); if (error) { setMsg(error.message); break; } } }
    setBusy(false); load();
  }
  async function setMov(m: Mov, patch: Partial<Mov>) { const { error } = await supabase.from('bank_movements').update(patch).eq('id', m.id); if (error) setMsg(error.message); else load(); }
  async function ignore(m: Mov) { const n = prompt('¿Por qué no corresponde a un cobro? (ej. préstamo, depósito de socio, devolución)'); if (n?.trim()) setMov(m, { status: 'ignorado', note: n.trim() }); }

  const shown = movs.filter(m => filter === 'todos' || m.status === filter);
  const tot = (st: string) => movs.filter(m => m.status === st).reduce((a, m) => a + m.amount_cents, 0);
  const exactCount = movs.filter(m => m.status === 'pendiente' && sugs.get(m.id)?.exact).length;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-white p-3 shadow-sm">
        <input type="month" className={field} value={month} onChange={e => setMonth(e.target.value)} />
        {canEdit && <>
          <input className={`${field} w-48`} placeholder="Cuenta (ej. Santander Viñedos)" value={account} onChange={e => setAccount(e.target.value)} />
          <label className="cursor-pointer rounded-lg border px-3 py-1.5 text-sm">📄 Subir estado de cuenta<input type="file" accept=".csv,.xls,.xlsx" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) readFile(f); e.target.value = ''; }} /></label>
          {exactCount > 0 && <button className={btn} disabled={busy} onClick={acceptAll}>✓ Conciliar {exactCount} sugerencias</button>}</>}
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {preview && <div className="space-y-2 rounded-xl border border-brand/30 bg-white p-3 text-sm">
        <p><b>{preview.file}</b>: {preview.rows.length} depósitos por {money(preview.rows.reduce((a, r) => a + r.amount_cents, 0))} ({preview.rows[0].moved_on} a {preview.rows[preview.rows.length - 1].moved_on}). Los que ya se habían importado no se duplican.</p>
        <div className="max-h-48 overflow-auto"><table className="w-full text-xs"><tbody>{preview.rows.slice(0, 30).map((r, i) => <tr key={i} className="border-t"><td className="px-2 py-1">{r.moved_on}</td><td className="px-2 py-1">{r.description}</td><td className="px-2 py-1 text-right">{money(r.amount_cents)}</td></tr>)}</tbody></table></div>
        <div className="flex gap-2"><button className={btn} disabled={busy} onClick={importIt}>Importar</button><button className="rounded-lg border px-3 py-1.5" onClick={() => setPreview(null)}>Cancelar</button></div>
      </div>}

      <div className="grid gap-2 sm:grid-cols-3">
        {([['pendiente', 'Por conciliar', 'text-amber-700'], ['conciliado', 'Conciliado', 'text-green-700'], ['ignorado', 'No son cobros', 'text-slate-500']] as const).map(([k, l, c]) =>
          <button key={k} className={`rounded-xl bg-white p-3 text-left shadow-sm ${filter === k ? 'ring-2 ring-brand' : ''}`} onClick={() => setFilter(k)}>
            <p className="text-xs text-slate-500">{l} · {movs.filter(m => m.status === k).length}</p><p className={`text-lg font-semibold ${c}`}>{money(tot(k))}</p></button>)}
      </div>

      <div className="overflow-x-auto rounded-xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-3 py-2">Fecha</th><th className="px-3 py-2">Movimiento del banco</th><th className="px-3 py-2 text-right">Depósito</th><th className="px-3 py-2">Tipo</th><th className="px-3 py-2">Cobros</th></tr></thead>
        <tbody>{shown.map(m => { const s = sugs.get(m.id); const lp = linked(m.id); return (
          <tr key={m.id} className="border-t align-top">
            <td className="whitespace-nowrap px-3 py-2">{m.moved_on}</td>
            <td className="px-3 py-2"><p className="max-w-xs break-words">{m.description || '—'}</p>{m.reference && <p className="text-xs text-slate-400">Ref. {m.reference}</p>}</td>
            <td className="px-3 py-2 text-right font-medium">{money(m.amount_cents)}</td>
            <td className="px-3 py-2">{canEdit && m.status === 'pendiente'
              ? <div className="space-y-1"><select className={field} value={m.kind} onChange={e => setMov(m, { kind: e.target.value })}><option value="transferencia">Transferencia</option><option value="tarjeta">Tarjeta</option><option value="otro">Otro</option></select>
                {m.kind === 'tarjeta' && terms.length > 0 && <select className={field} value={m.terminal_id ?? ''} onChange={e => setMov(m, { terminal_id: e.target.value || null })}><option value="">Terminal…</option>{terms.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</div>
              : <span className="text-xs">{m.kind}{m.terminal_id ? ` · ${terms.find(t => t.id === m.terminal_id)?.name ?? ''}` : ''}</span>}</td>
            <td className="px-3 py-2 text-xs">
              {m.status === 'conciliado' && <div className="space-y-0.5">{lp.map(p => <p key={p.id}>✓ Folio {p.folio} · <PersonLink kind="student" id={p.student_id}>{p.customer}</PersonLink> · {p.paid_on} · {money(p.amount_cents)}</p>)}
                <p className="text-slate-400">{m.matched_name}{canEdit && <button className="ml-2 underline" onClick={() => link(m, [])}>deshacer</button>}</p></div>}
              {m.status === 'ignorado' && <p className="text-slate-500">{m.note}{canEdit && <button className="ml-2 underline" onClick={() => setMov(m, { status: 'pendiente' })}>regresar</button>}</p>}
              {m.status === 'pendiente' && <div className="space-y-1">
                {s ? <p className={s.exact ? 'text-green-700' : 'text-amber-700'}>Sugerido: {s.label}</p> : <p className="text-slate-400">Sin cobro que coincida</p>}
                {canEdit && <div className="flex flex-wrap gap-2">
                  {s && <button className="rounded border border-green-300 px-2 py-0.5 text-green-700" onClick={() => link(m, s.ids)}>✓ Conciliar</button>}
                  <button className="rounded border px-2 py-0.5" onClick={() => setPick(m)}>Elegir cobros</button>
                  <button className="rounded border px-2 py-0.5 text-slate-500" onClick={() => ignore(m)}>No es cobro</button></div>}
              </div>}
            </td>
          </tr>); })}
          {!shown.length && <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-400">{movs.length ? 'Nada en este filtro.' : 'Sube el estado de cuenta del mes (Excel o CSV de la banca en línea).'}</td></tr>}
        </tbody></table></div>

      {notInBank.length > 0 && <div className="rounded-xl bg-white p-3 shadow-sm">
        <p className="text-sm font-semibold text-red-700">Cobros con transferencia o tarjeta sin depósito en el banco ({notInBank.length} · {money(notInBank.reduce((a, p) => a + p.amount_cents, 0))})</p>
        <p className="text-xs text-slate-500">De este mes, con más de 3 días. Si ya subiste el estado completo, revisa estos: puede faltar el dinero o el método de pago estar mal capturado.</p>
        <div className="mt-2 max-h-72 overflow-auto"><table className="w-full text-xs"><tbody>{notInBank.map(p => <tr key={p.id} className="border-t">
          <td className="px-2 py-1">{p.paid_on}</td><td className="px-2 py-1">Folio {p.folio}</td><td className="px-2 py-1"><PersonLink kind="student" id={p.student_id}>{p.customer}</PersonLink></td>
          <td className="px-2 py-1">{p.method}{p.reference ? ` · ${p.reference}` : ''}</td><td className="px-2 py-1 text-right">{money(p.amount_cents)}</td></tr>)}</tbody></table></div>
      </div>}

      {pick && <PickPayments m={pick} pays={pays.filter(p => !used.has(p.id) || links.some(l => l.movement_id === pick.id && l.sale_payment_id === p.id))}
        onClose={() => setPick(null)} onSave={(ids, note) => { link(pick, ids, note); setPick(null); }} />}
    </div>
  );
}

function PickPayments({ m, pays, onClose, onSave }: { m: Mov; pays: Pay[]; onClose: () => void; onSave: (ids: string[], note?: string) => void }) {
  const [q, setQ] = useState(''); const [sel, setSel] = useState<Set<string>>(new Set()); const [note, setNote] = useState('');
  const near = pays.filter(p => Math.abs(diffDays(m.moved_on, p.paid_on)) <= 10 && (!q || `${p.customer} ${p.folio} ${p.reference ?? ''} ${(p.amount_cents / 100).toFixed(0)}`.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => Math.abs(a.amount_cents - m.amount_cents) - Math.abs(b.amount_cents - m.amount_cents) || a.paid_on.localeCompare(b.paid_on));
  const sum = pays.filter(p => sel.has(p.id)).reduce((a, p) => a + p.amount_cents, 0); const dif = m.amount_cents - sum;
  return (
    <Modal title={`Depósito ${m.moved_on} · ${money(m.amount_cents)}`} onClose={onClose} wide>
      <p className="text-xs text-slate-500">{m.description}</p>
      <input className={`${field} w-full`} placeholder="Buscar nombre, folio, referencia o monto" value={q} onChange={e => setQ(e.target.value)} />
      <div className="max-h-80 overflow-auto"><table className="w-full text-sm"><tbody>{near.map(p => <tr key={p.id} className="border-t">
        <td className="px-2 py-1"><input type="checkbox" checked={sel.has(p.id)} onChange={() => setSel(s => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })} /></td>
        <td className="px-2 py-1">{p.paid_on}</td><td className="px-2 py-1">Folio {p.folio} · {p.customer}</td><td className="px-2 py-1 text-xs">{p.method}</td><td className="px-2 py-1 text-right">{money(p.amount_cents)}</td></tr>)}
        {!near.length && <tr><td className="px-2 py-4 text-center text-slate-400">Sin cobros por transferencia o tarjeta cerca de esa fecha.</td></tr>}</tbody></table></div>
      <p className={`text-sm ${dif === 0 ? 'text-green-700' : 'text-amber-700'}`}>Seleccionado {money(sum)} · diferencia {money(dif)}{dif > 0 && sum ? ' (falta)' : dif < 0 ? ' (comisión o sobra)' : ''}</p>
      {dif !== 0 && sel.size > 0 && <input className={`${field} w-full`} placeholder="Nota de la diferencia (comisión, dos pagos juntos…)" value={note} onChange={e => setNote(e.target.value)} />}
      <div className="flex gap-2"><button className={btn} disabled={!sel.size} onClick={() => onSave([...sel], note.trim() || undefined)}>Conciliar</button><button className="rounded-lg border px-3 py-1.5 text-sm" onClick={onClose}>Cancelar</button></div>
    </Modal>
  );
}

import { downloadXlsx, stamp } from '../lib/exportXlsx';
import { useCallback, useEffect, useMemo, useState } from 'react';
import BankReconcile from './BankReconcile';
import { PersonLink } from '../lib/person';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { usePersisted } from '../lib/usePersisted';
import { formatMXN } from '../lib/money';
import { computeOwed, todayMx, monthName, type OwedItem } from '../lib/owed';
import { partialMonth, DEFAULT_PARTIAL_TIERS, type PartialTier } from '@domain/billing';
import { toCents } from './Billing';
import { Photo } from './StudentProfile';
import { ModuleTabs } from './ui';
import EvoSalesImport from './EvoSalesImport';
import PaymentReminders from './PaymentReminders';
import { StudentCardById } from './Students';
import { addProof, ProofBox } from './Proofs';
import { takeNavData } from '../lib/nav';

const field = 'rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand';
const btn = 'rounded-lg bg-brand px-4 py-2 text-sm text-white disabled:opacity-50';
const money = (c: number) => formatMXN(c);

interface Session { id: string; company_id: string; opened_by: string; opened_name: string | null; opened_at: string; opened_on: string; opening_cents: number;
  closed_at: string | null; counted_cents: number | null; auto_closed: boolean }
interface Method { id: string; name: string; kind: string }
interface Stu { id: string; full_name: string; family_id: string | null; photo_path: string | null; kind: string; is_active: boolean }
interface Prod { id: string; name: string; category: string; price_cents: number; sizes?: string[] }
interface Sale { id: string; folio: number; student_id: string | null; customer_name: string | null; sold_at: string; total_cents: number; seller_name: string | null;
  created_by: string; session_id: string | null;
  cancelled_at: string | null; cancel_reason: string | null; note: string | null; cancel_requested_at?: string | null; cancel_request_reason?: string | null;
  cancel_requested_name?: string | null; cancelled_name?: string | null; sold_on?: string }
interface Bal { sale_id: string; company_id: string; student_id: string | null; folio: number; sold_on: string; total_cents: number; paid_cents: number; balance_cents: number }
interface Line { sale_id: string; kind: string; description: string; amount_cents: number; base_cents: number; discount_cents: number; surcharge_cents: number }
interface Pay { id?: string; receipt_no?: number | null; sale_id: string; payment_method_id: string; amount_cents: number; reference: string | null; paid_on?: string; paid_at?: string; session_id?: string | null; is_installment?: boolean; author_name?: string | null }

export default function Caja() {
  const { companies, companyId, can, user } = useAuth();
  const [co, setCo] = usePersisted('caja.sucursal', companyId !== 'all' ? companyId : companies[0]?.id ?? '');
  useEffect(() => { if (companyId !== 'all') setCo(companyId); }, [companyId, setCo]);
  const canSell = can('cashbox', 'edit');
  const [tab, setTab] = usePersisted('caja.tab', canSell ? 'cobrar' : 'hoy');
  const [session, setSession] = useState<Session | null>(null); const [methods, setMethods] = useState<Method[]>([]);
  const [msg, setMsg] = useState<string | null>(null); const [opening, setOpening] = useState(''); const [closing, setClosing] = useState(false);
  const loadSession = useCallback(async () => {
    if (!co || !user) return;
    const [s, m] = await Promise.all([
      supabase.from('cash_sessions').select('*').eq('company_id', co).eq('opened_by', user.id).is('closed_at', null).maybeSingle(),
      supabase.from('payment_methods').select('id,name,kind').eq('is_active', true).order('sort')]);
    const ss = s.data as Session | null;
    setSession(ss && ss.opened_on === todayMx() ? ss : null);   // una caja de otro día se cierra sola al abrir/cobrar
    setMethods((m.data as Method[]) ?? []);
  }, [co, user]);
  useEffect(() => { loadSession(); }, [loadSession]);

  async function open() {
    setMsg(null); const { error } = await supabase.rpc('open_cash', { p_company: co, p_opening: toCents(opening) });
    if (error) setMsg(error.message); else { setOpening(''); loadSession(); }
  }
  const tabs: [string, string][] = [...(canSell ? [['cobrar', 'Cobrar'] as [string, string]] : []), ['hoy', 'Hoy · flujo de caja'], ['adeudos', 'Adeudos'], ['avisos', 'Avisos de pago'], ...(can('cashbox', 'configure') ? [['conciliacion', 'Conciliación bancaria'] as [string, string]] : [])];
  const canImport = can('cashbox', 'configure') || can('billing', 'configure');
  const current = tabs.some(t => t[0] === tab) || (tab === 'importar' && canImport) || (tab === 'terminales' && can('cashbox', 'configure')) ? tab : tabs[0][0];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-white p-3 text-sm shadow-sm">
        <select className={field} value={co} onChange={e => setCo(e.target.value)}>{companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}</select>
        {canSell && (session
          ? <><span className="rounded-full bg-green-100 px-3 py-1 text-green-800">Caja abierta · {session.opened_name} · desde {new Date(session.opened_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })} · fondo {money(session.opening_cents)}</span>
            <button className="ml-auto rounded-lg border border-red-300 px-3 py-2 text-red-700" onClick={() => setClosing(true)}>Cerrar caja</button></>
          : <><span className="text-slate-500">Tu caja está cerrada.</span>
            <input className={`${field} w-32`} placeholder="Fondo inicial $" value={opening} onChange={e => setOpening(e.target.value)} />
            <button className={btn} onClick={open}>Abrir caja</button>
            <span className="text-xs text-slate-400">Si no la cierras, se cierra sola al terminar el día.</span></>)}
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {closing && session && <CloseCash session={session} methods={methods} onDone={() => { setClosing(false); loadSession(); }} />}
      <ModuleTabs id="caja" tabs={tabs} settings={[...(canImport ? [['importar', 'Importar historial de EVO'] as [string, string]] : []), ...(can('cashbox', 'configure') ? [['terminales', 'Terminales de tarjeta'] as [string, string]] : [])]} value={current} onChange={setTab} />
      {co && current === 'importar' && <EvoSalesImport co={co} />}
      {co && current === 'terminales' && <Terminals co={co} />}
      {co && current === 'conciliacion' && <BankReconcile co={co} />}
      {co && current === 'cobrar' && (session ? <Cobrar co={co} methods={methods} /> : <p className="rounded-xl border border-dashed bg-white p-4 text-sm text-slate-500">Abre tu caja para cobrar.</p>)}
      {co && current === 'hoy' && <Today co={co} methods={methods} />}
      {co && current === 'adeudos' && <Debts co={co} />}
      {co && current === 'avisos' && <PaymentReminders co={co} />}
    </div>
  );
}

// ---------------------------------------------------------------- Cobrar
function Cobrar({ co, methods }: { co: string; methods: Method[] }) {
  const [students, setStudents] = useState<Stu[]>([]); const [q, setQ] = useState(''); const [who, setWho] = useState<Stu | null>(null);
  const [counter, setCounter] = useState(false); const [customer, setCustomer] = useState('');
  const [rawOwed, setOwed] = useState<OwedItem[]>([]); const [sel, setSel] = useState<Set<string>>(new Set()); const [next, setNext] = useState(false);
  const [partial, setPartial] = useState<Record<string, string>>({}); const [tiers, setTiers] = useState<PartialTier[]>(DEFAULT_PARTIAL_TIERS);
  // mes parcial: se cobra por clase desde la fecha elegida, más el recargo según cuántas clases
  const owed = useMemo(() => rawOwed.map(i => partial[i.key] ? applyPartial(i, partial[i.key], tiers) : i), [rawOwed, partial, tiers]);
  const [family, setFamily] = useState<Stu[]>([]); const [credit, setCredit] = useState(0);
  const [products, setProducts] = useState<Prod[]>([]); const [cart, setCart] = useState<{ p: Prod; qty: number; size: string }[]>([]);
  const [extra, setExtra] = useState({ description: '', amount: '', event_id: '' }); const [others, setOthers] = useState<{ description: string; amount: number; event_id: string }[]>([]);
  const [events, setEvents] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { supabase.from('events').select('id,name').eq('company_id', co).eq('is_closed', false).order('date', { ascending: false }).then(r => setEvents(r.data ?? [])); }, [co]);
  const [pays, setPays] = useState<PayLine[]>([]);
  const terminals = useTerminals(co);
  const [note, setNote] = useState(''); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null); const [leaveDebt, setLeaveDebt] = useState(false);
  const [bals, setBals] = useState<Bal[]>([]);

  useEffect(() => {
    Promise.all([supabase.from('students').select('id,full_name,family_id,photo_path,kind,is_active').eq('company_id', co).eq('is_active', true).order('full_name').limit(3000),
      supabase.from('products').select('id,name,category,price_cents,sizes').eq('company_id', co).eq('is_active', true).is('deleted_at', null).order('category').order('name')])
      .then(([s, p]) => {
        const list = (s.data as Stu[]) ?? []; setStudents(list); setProducts((p.data as Prod[]) ?? []);
        const pre = takeNavData('caja.preselect'); const st = pre ? list.find(x => x.id === pre) : null; if (st) setWho(st);   // "Nueva venta" desde la ficha
      });
  }, [co]);
  const reset = () => { setLeaveDebt(false); setBals([]); setWho(null); setCounter(false); setCustomer(''); setOwed([]); setSel(new Set()); setCart([]); setOthers([]); setPays([]); setNote(''); setFamily([]); setCredit(0); setNext(false); };

  const loadOwed = useCallback(async (st: Stu, includeNext: boolean) => {
    setLoading(true); setMsg(null);
    const fam = st.family_id ? ((await supabase.from('students').select('id,full_name,family_id,photo_path,kind,is_active').eq('family_id', st.family_id).eq('company_id', co).eq('is_active', true)).data as Stu[] ?? []) : [st];
    setFamily(fam);
    const r = await computeOwed({ company: co, studentIds: fam.map(x => x.id), includeNext });
    if (r.error) setMsg(r.error);
    setOwed(r.items); setSel(new Set(r.items.filter(i => !i.future).map(i => i.key))); setPartial({}); if (r.partialTiers) setTiers(r.partialTiers);
    const c = await supabase.rpc('student_credit', { p_student: st.id }); setCredit(Number(c.data ?? 0));
    const b = await supabase.from('sale_balances').select('*').in('student_id', fam.map(x => x.id)).gt('balance_cents', 0).order('sold_on');
    setBals((b.data as Bal[]) ?? []);
    setLoading(false);
  }, [co]);
  useEffect(() => { if (who) loadOwed(who, next); }, [who, next, loadOwed]);

  const lines = useMemo(() => [
    ...owed.filter(i => sel.has(i.key)).map(i => ({ kind: i.kind, student_id: i.studentId, subscription_id: i.subscriptionId ?? null, month: i.month ?? null, year: i.year ?? null,
      description: i.description, base_cents: i.base, discount_cents: i.discount, surcharge_cents: i.surcharge, amount_cents: i.amount, detail: i.detail })),
    ...cart.map(c => ({ kind: 'producto', student_id: who?.id ?? null, product_id: c.p.id, qty: c.qty, description: `${c.p.name}${c.size ? ` (${c.size})` : ''}${c.qty > 1 ? ` × ${c.qty}` : ''}`,
      base_cents: c.p.price_cents * c.qty, discount_cents: 0, surcharge_cents: 0, amount_cents: c.p.price_cents * c.qty, detail: c.size ? { size: c.size } : {} })),
    ...others.map(o => ({ kind: 'otro', student_id: who?.id ?? null, description: o.description, base_cents: o.amount, discount_cents: 0, surcharge_cents: 0, amount_cents: o.amount, event_id: o.event_id || null })),
  ], [owed, sel, cart, others, who]);
  const total = lines.reduce((n, l) => n + l.amount_cents, 0);
  const paid = pays.reduce((n, p) => n + toCents(p.amount), 0);
  const over = paid - total;
  useEffect(() => { const ef = methods.find(m => m.kind === 'efectivo') ?? methods[0]; setPays(ps => ps.length ? ps : ef ? [newLine(ef.id)] : []); }, [methods]);

  async function charge() {
    setMsg(null);
    if (!lines.length) return setMsg('Agrega algo que cobrar.');
    if (over < 0 && !(who && leaveDebt)) return setMsg(`Faltan ${money(-over)} por pagar. Marca "Dejar adeudo" si va a pagar después.`);
    if (over > 0 && !who) return setMsg('En venta de mostrador no puede quedar saldo a favor: ajusta lo pagado.');
    const bad = proofProblem(pays.filter(p => toCents(p.amount) > 0), methods, terminals); if (bad) return setMsg(bad);
    setBusy(true);
    // el saldo a favor dice de dónde salió: lo que se pagó de más en esta venta
    const allLines = over > 0 ? [...lines, { kind: 'saldo_favor', student_id: who!.id, description: `Saldo a favor: pagó ${money(paid)} por ${money(total)} (${pays.filter(p => toCents(p.amount) > 0).map(p => methodName(p.method)).join(' + ')})`,
      base_cents: over, discount_cents: 0, surcharge_cents: 0, amount_cents: over }] : lines;
    const real = pays.filter(p => toCents(p.amount) > 0);
    const { data, error } = await supabase.rpc('register_sale', { p_company: co, p_student: who?.id ?? null, p_customer: counter ? customer : null, p_lines: allLines,
      p_payments: real.map(p => ({ payment_method_id: p.method, amount_cents: toCents(p.amount), reference: payRef(p, terminals) })), p_note: note });
    if (error) { setBusy(false); return setMsg(error.message); }
    const err = await attachProofs(co, data as string, real, methods);
    setBusy(false); if (err) setMsg(err);
    setReceipt(data as string); reset();
  }

  if (receipt) return <Receipt saleId={receipt} onNew={() => setReceipt(null)} />;
  const found = q.trim().length >= 2 ? students.filter(s => s.full_name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 10) : [];
  const methodName = (id: string) => methods.find(m => m.id === id)?.name ?? '';
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <div className="space-y-3">
        {!who && !counter && <div className="space-y-2 rounded-xl bg-white p-4 shadow-sm">
          <div className="flex gap-2"><input autoFocus className={`${field} flex-1`} placeholder="Buscar alumna por nombre…" value={q} onChange={e => setQ(e.target.value)} />
            <button className="rounded-lg border px-3 py-2 text-sm" onClick={() => setCounter(true)}>Venta de mostrador</button></div>
          {found.map(s => <button key={s.id} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-slate-50" onClick={() => { setWho(s); setQ(''); }}>
            <Photo path={s.photo_path} size={28} />{s.full_name}{s.kind === 'prospecto' && <span className="text-xs text-amber-700">prospecto</span>}</button>)}
        </div>}
        {(who || counter) && <div className="space-y-3 rounded-xl bg-white p-4 shadow-sm">
          <div className="flex items-center gap-3">{who ? <><Photo path={who.photo_path} size={44} /><div><b><PersonLink kind="student" id={who.id}>{who.full_name}</PersonLink></b>
            {family.length > 1 && <p className="text-xs text-slate-500">Se cobra junto con su familia: {family.filter(f => f.id !== who.id).map(f => f.full_name).join(', ')}</p>}
            {credit > 0 && <p className="text-xs text-green-700">Tiene {money(credit)} a favor</p>}</div></>
            : <input className={`${field} w-64`} placeholder="Nombre del cliente (opcional)" value={customer} onChange={e => setCustomer(e.target.value)} />}
            <button className="ml-auto text-sm text-slate-500" onClick={reset}>Cambiar</button></div>

          {who && <div className="space-y-1">
            <div className="flex items-center gap-2"><h4 className="text-sm font-semibold">Lo que debe hoy</h4>
              <label className="ml-auto flex items-center gap-1 text-xs"><input type="checkbox" checked={next} onChange={e => setNext(e.target.checked)} />Incluir el mes siguiente (pronto pago)</label></div>
            {loading && <p className="text-sm text-slate-400">Calculando…</p>}
            {!loading && !owed.length && <p className="text-sm text-green-700">✓ Sin adeudos.</p>}
            {owed.map(i => <label key={i.key} className={`flex items-start gap-2 rounded-lg border p-2 text-sm ${i.overdue ? 'border-red-200 bg-red-50/50' : ''}`}>
              <input type="checkbox" className="mt-1" checked={sel.has(i.key)} onChange={e => { const n = new Set(sel); if (e.target.checked) n.add(i.key); else n.delete(i.key); setSel(n); }} />
              <span className="flex-1">{i.description}{i.overdue && <span className="ml-1 text-xs text-red-700">vencida</span>}
                <span className="block text-xs text-slate-500">{chargeDetail(i)}</span></span>
              <b>{money(i.amount)}</b></label>)}
            {owed.filter(i => i.kind === 'mensualidad' && sel.has(i.key)).map(i => <div key={`p${i.key}`} className="flex flex-wrap items-center gap-2 pl-6 text-xs text-slate-600">
              <label className="flex items-center gap-1"><input type="checkbox" checked={!!partial[i.key]} onChange={e => setPartial(p => {
                const n = { ...p }; if (e.target.checked) { const m = i.month!.slice(0, 7); n[i.key] = todayMx().slice(0, 7) === m ? todayMx() : `${m}-01`; } else delete n[i.key]; return n; })} />
                Mes parcial {monthName(i.month!.slice(0, 7))}</label>
              {partial[i.key] && <>desde <input type="date" className="rounded border px-1" min={`${i.month!.slice(0, 7)}-01`} max={`${i.month!.slice(0, 7)}-31`} value={partial[i.key]}
                onChange={e => setPartial(p => ({ ...p, [i.key]: e.target.value }))} />
                {!rawOwed.find(r => r.key === i.key)?.weekdays?.length && <span className="text-amber-700">sin días de clase en su plan: asígnale grupo y días</span>}</>}
            </div>)}
          </div>}

          {bals.length > 0 && <div className="space-y-1"><h4 className="text-sm font-semibold">Recibos con saldo pendiente</h4>
            {bals.map(b => <Installment key={b.sale_id} b={b} methods={methods} credit={credit} who={family.find(f => f.id === b.student_id)?.full_name ?? ''} onDone={() => who && loadOwed(who, next)} onOpen={setReceipt} />)}</div>}
          <div className="space-y-1">
            <h4 className="text-sm font-semibold">Productos y otros</h4>
            <select className={`${field} w-full`} value="" onChange={e => { const p = products.find(x => x.id === e.target.value); if (p) setCart(c => [...c, { p, qty: 1, size: p.sizes?.[0] ?? '' }]); }}>
              <option value="">+ Agregar producto…</option>{products.map(p => <option key={p.id} value={p.id}>{p.name} · {money(p.price_cents)}</option>)}</select>
            {cart.map((c, ci) => <div key={ci} className="flex flex-wrap items-center gap-2 text-sm"><span className="flex-1">{c.p.name}</span>
              {(c.p.sizes?.length ?? 0) > 0 && <select className="rounded border px-1 py-1" value={c.size} onChange={e => setCart(cart.map((x, j) => j === ci ? { ...x, size: e.target.value } : x))}>
                {c.p.sizes!.map(z => <option key={z} value={z}>Talla {z}</option>)}</select>}
              <input type="number" min={1} className="w-16 rounded border px-2 py-1" value={c.qty} onChange={e => setCart(cart.map((x, j) => j === ci ? { ...x, qty: Math.max(1, +e.target.value) } : x))} />
              <b className="w-24 text-right">{money(c.p.price_cents * c.qty)}</b><button className="text-xs text-red-600" onClick={() => setCart(cart.filter((_, j) => j !== ci))}>Quitar</button></div>)}
            {others.map((o, i) => <div key={i} className="flex items-center gap-2 text-sm"><span className="flex-1">{o.description}{o.event_id && <span className="ml-1 text-xs text-slate-500">🎪 {events.find(e => e.id === o.event_id)?.name}</span>}</span><b>{money(o.amount)}</b>
              <button className="text-xs text-red-600" onClick={() => setOthers(others.filter((_, j) => j !== i))}>Quitar</button></div>)}
            <div className="flex gap-2"><input className={`${field} flex-1`} placeholder="Otro concepto (ej. inscripción a evento)" value={extra.description} onChange={e => setExtra({ ...extra, description: e.target.value })} />
              <input className={`${field} w-28`} placeholder="$" value={extra.amount} onChange={e => setExtra({ ...extra, amount: e.target.value })} />
              {events.length > 0 && <select className={`${field} w-40`} value={extra.event_id} onChange={e => setExtra({ ...extra, event_id: e.target.value })} title="Ligar a un evento"><option value="">Sin evento</option>{events.map(e => <option key={e.id} value={e.id}>🎪 {e.name}</option>)}</select>}
              <button disabled={!extra.description.trim() || !extra.amount} className="text-sm text-brand disabled:text-slate-300" onClick={() => { setOthers([...others, { description: extra.description.trim(), amount: toCents(extra.amount), event_id: extra.event_id }]); setExtra({ description: '', amount: '', event_id: extra.event_id }); }}>Agregar</button></div>
          </div>
        </div>}
      </div>

      {(who || counter) && <div className="h-fit space-y-3 rounded-xl bg-white p-4 shadow-sm lg:sticky lg:top-4">
        <div className="flex items-baseline justify-between"><span className="text-sm text-slate-500">Total</span><span className="text-2xl font-bold">{money(total)}</span></div>
        <h4 className="text-sm font-semibold">Forma de pago</h4>
        {pays.map((p, i) => <div key={i} className="space-y-1">
          <div className="flex gap-2"><select className={`${field} flex-1`} value={p.method} onChange={e => setPays(pays.map((x, j) => j === i ? { ...x, method: e.target.value } : x))}>
            {methods.filter(m => m.name !== 'Saldo a favor' || credit > 0).map(m => <option key={m.id} value={m.id}>{m.name}{m.name === 'Saldo a favor' ? ` (${money(credit)})` : ''}</option>)}</select>
            <input className={`${field} w-28`} placeholder="$" value={p.amount} onChange={e => setPays(pays.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} />
            {pays.length > 1 && <button className="text-xs text-red-600" onClick={() => setPays(pays.filter((_, j) => j !== i))}>×</button>}</div>
          <PayExtra p={p} kind={methods.find(m => m.id === p.method)?.kind ?? ''} isCredit={methodName(p.method) === 'Saldo a favor'} terminals={terminals} onChange={v => setPays(pays.map((x, j) => j === i ? { ...x, ...v } : x))} />
        </div>)}
        <div className="flex gap-3 text-xs"><button className="text-brand" onClick={() => setPays([...pays, newLine(methods[0]?.id ?? '')])}>+ Otra forma de pago</button>
          <button className="text-brand" onClick={() => setPays(pays.map((x, j) => j === 0 ? { ...x, amount: ((total - pays.slice(1).reduce((n, y) => n + toCents(y.amount), 0)) / 100).toFixed(2) } : x))}>Poner el total</button></div>
        {(paid > 0 || leaveDebt) && <p className={`text-sm ${over < 0 ? 'text-red-700' : over > 0 ? 'text-green-700' : 'text-slate-600'}`}>
          {over < 0 ? `Faltan ${money(-over)}` : over > 0 ? (who ? `Quedan ${money(over)} a favor de ${who.full_name}` : `Sobran ${money(over)}: da cambio y ajusta lo pagado`) : 'Pago exacto'}</p>}
        {over < 0 && who && <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-2 text-sm"><input type="checkbox" className="mt-1" checked={leaveDebt} onChange={e => setLeaveDebt(e.target.checked)} />
          <span>Dejar adeudo de <b>{money(-over)}</b>: queda en su historial y lo puede pagar después en abonos.</span></label>}
        <input className={`${field} w-full`} placeholder="Nota (opcional)" value={note} onChange={e => setNote(e.target.value)} />
        <button disabled={busy || !lines.length || (over < 0 && !(who && leaveDebt))} className={`${btn} w-full py-3 text-base`} onClick={charge}>{busy ? 'Cobrando…' : over < 0 && leaveDebt ? `Cobrar ${money(paid)} y dejar ${money(-over)} de adeudo` : `Cobrar ${money(total)}`}</button>
        {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
        <p className="text-xs text-slate-500">Si paga en efectivo y da de más, pon sólo lo que se queda (el total) y entrega el cambio.</p>
      </div>}
    </div>
  );
}

function Installment({ b, methods, credit, who, onDone, onOpen }: { b: Bal; methods: Method[]; credit: number; who: string; onDone: () => void; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false); const [m, setM] = useState(methods.find(x => x.kind === 'efectivo')?.id ?? methods[0]?.id ?? '');
  const [amount, setAmount] = useState(''); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<PayLine>(newLine('')); const terminals = useTerminals(b.company_id);
  async function pay() {
    setMsg(null);
    const pl = { ...line, method: m, amount };
    const bad = proofProblem([pl], methods, terminals); if (bad) return setMsg(bad);
    setBusy(true);
    const { error } = await supabase.rpc('add_payment', { p_sale: b.sale_id, p_method: m, p_amount: toCents(amount), p_reference: payRef(pl, terminals) });
    if (error) { setBusy(false); return setMsg(error.message); }
    const err = await attachProofs(b.company_id, b.sale_id, [pl], methods, true);
    setBusy(false); if (err) return setMsg(err); setOpen(false); setAmount(''); setLine(newLine('')); onDone();
  }
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-2 text-sm">
      <div className="flex flex-wrap items-center gap-2"><button className="text-brand" onClick={() => onOpen(b.sale_id)}>F {b.folio}</button>
        <span className="text-slate-600">{b.sold_on} · {who} · total {money(b.total_cents)} · pagado {money(b.paid_cents)}</span>
        <b className="ml-auto text-red-700">debe {money(b.balance_cents)}</b>
        {!open && <button className="rounded-lg bg-brand px-3 py-1 text-xs text-white" onClick={() => { setOpen(true); setAmount((b.balance_cents / 100).toFixed(2)); }}>Abonar</button>}</div>
      {open && <div className="mt-2 flex flex-wrap items-center gap-2">
        <select className="rounded border px-2 py-1" value={m} onChange={e => setM(e.target.value)}>{methods.filter(x => x.name !== 'Saldo a favor' || credit > 0).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <input className="w-28 rounded border px-2 py-1" value={amount} onChange={e => setAmount(e.target.value)} />
        <div className="w-full"><PayExtra p={line} kind={methods.find(x => x.id === m)?.kind ?? ''} isCredit={methods.find(x => x.id === m)?.name === 'Saldo a favor'} terminals={terminals} onChange={v => setLine({ ...line, ...v })} /></div>
        <button disabled={busy} className="rounded-lg bg-green-600 px-3 py-1 text-white" onClick={pay}>Registrar abono</button><button className="text-slate-500" onClick={() => setOpen(false)}>Cancelar</button></div>}
      {msg && <p className="text-red-700">{msg}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- Comprobantes de cada cobro
interface Terminal { id: string; name: string; provider: string; affiliation: string | null }
interface PayLine { method: string; amount: string; reference: string; files: File[]; terminal: string; auth: string }
const newLine = (method: string): PayLine => ({ method, amount: '', reference: '', files: [], terminal: '', auth: '' });
function useTerminals(co: string) {
  const [t, setT] = useState<Terminal[]>([]);
  useEffect(() => { if (co) supabase.from('card_terminals').select('id,name,provider,affiliation').eq('company_id', co).eq('is_active', true).order('name').then(r => setT((r.data as Terminal[]) ?? [])); }, [co]);
  return t;
}
/** Ningún pago sin comprobante: transferencia con su archivo; tarjeta con terminal y número de autorización. */
function proofProblem(lines: PayLine[], methods: Method[], terminals: Terminal[]): string | null {
  for (const l of lines) {
    const m = methods.find(x => x.id === l.method); if (!m || m.name === 'Saldo a favor') continue;
    if (m.kind === 'transferencia' && !l.files.length) return 'Sube el comprobante de la transferencia (foto o PDF) para registrar el pago.';
    if (m.kind === 'tarjeta') {
      if (terminals.length && !l.terminal) return 'Elige con qué terminal se cobró la tarjeta.';
      if (!l.auth.trim()) return 'Escribe el número de autorización del voucher de la tarjeta.';
    }
  }
  return null;
}
const payRef = (l: PayLine, terminals: Terminal[]) => {
  const t = terminals.find(x => x.id === l.terminal);
  return [l.reference.trim(), t ? `Terminal ${t.name}` : '', l.auth.trim() ? `Aut. ${l.auth.trim()}` : ''].filter(Boolean).join(' · ') || null;
};
/** Liga los comprobantes a los pagos recién registrados (por forma de pago y monto). */
async function attachProofs(co: string, saleId: string, lines: PayLine[], methods: Method[], latestOnly = false): Promise<string | null> {
  const r = await supabase.from('sale_payments').select('id,payment_method_id,amount_cents,receipt_no').eq('sale_id', saleId).order('receipt_no', { ascending: !latestOnly, nullsFirst: !latestOnly });
  const left = [...((r.data ?? []) as { id: string; payment_method_id: string; amount_cents: number }[])];
  try {
    for (const l of lines) {
      const m = methods.find(x => x.id === l.method); if (!m || m.name === 'Saldo a favor' || !['transferencia', 'tarjeta'].includes(m.kind)) continue;
      const i = left.findIndex(x => x.payment_method_id === l.method && Number(x.amount_cents) === toCents(l.amount)); if (i < 0) continue;
      const pay = left.splice(i, 1)[0];
      const t = { target: 'sale_payment' as const, targetId: pay.id };
      if (m.kind === 'tarjeta') await addProof(co, t, { kind: 'tarjeta', terminalId: l.terminal || null, authCode: l.auth, amountCents: toCents(l.amount), file: l.files[0] ?? null });
      for (const f of m.kind === 'tarjeta' ? l.files.slice(1) : l.files) await addProof(co, t, { kind: m.kind as 'transferencia' | 'tarjeta', file: f, amountCents: toCents(l.amount) });
    }
  } catch (e) { return `El pago quedó registrado, pero el comprobante no se subió: ${(e as Error).message}. Súbelo en "Hoy · flujo de caja".`; }
  return null;
}
function PayExtra({ p, kind, isCredit, terminals, onChange }: { p: PayLine; kind: string; isCredit: boolean; terminals: Terminal[]; onChange: (v: Partial<PayLine>) => void }) {
  if (isCredit || kind === 'efectivo') return null;
  const files = <label className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-xs ${kind === 'transferencia' && !p.files.length ? 'border-red-300 text-red-700' : ''}`}>
    📎 {p.files.length ? `${p.files.length} archivo(s)` : kind === 'transferencia' ? 'Comprobante de transferencia (obligatorio)' : 'Foto del voucher (opcional)'}
    <input type="file" multiple accept="image/*,application/pdf" className="hidden" onChange={e => onChange({ files: [...p.files, ...(e.target.files ? [...e.target.files] : [])] })} /></label>;
  return (
    <div className="space-y-1">
      {kind === 'tarjeta' && <div className="flex gap-2">
        {terminals.length > 0 && <select className="flex-1 rounded-lg border px-2 py-1 text-xs" value={p.terminal} onChange={e => onChange({ terminal: e.target.value })}>
          <option value="">Terminal…</option>{terminals.map(t => <option key={t.id} value={t.id}>{t.name}{t.affiliation ? ` · afil. ${t.affiliation}` : ''}</option>)}</select>}
        <input className="w-36 rounded-lg border px-2 py-1 text-xs" placeholder="Autorización (obligatorio)" value={p.auth} onChange={e => onChange({ auth: e.target.value })} /></div>}
      {kind !== 'tarjeta' && <input className="w-full rounded-lg border px-2 py-1 text-xs" placeholder="Referencia o clave de rastreo (opcional)" value={p.reference} onChange={e => onChange({ reference: e.target.value })} />}
      <div className="flex flex-wrap items-center gap-2">{files}{p.files.length > 0 && <button className="text-xs text-slate-500" onClick={() => onChange({ files: [] })}>quitar</button>}</div>
    </div>
  );
}

function applyPartial(i: OwedItem, from: string, tiers: readonly PartialTier[]): OwedItem {
  const d = i.detail as { adjustments?: { amount: number }[] };
  if (i.kind !== 'mensualidad' || !i.weekdays?.length) return i;
  const price = i.base + (d.adjustments ?? []).reduce((n, a) => n + a.amount, 0);   // con beca o descuento, sin pronto pago, hermanos ni recargo
  const pm = partialMonth({ price, month: i.month!.slice(0, 7), weekdays: i.weekdays, from, tiers });
  if (pm.full) return i;   // le tocan todas las clases: mes completo normal (con sus descuentos)
  const up = pm.total - pm.base;   // recargo (o redondeo a pesos)
  return { ...i, description: `${i.description} · parcial: ${pm.classes} de ${pm.classesInMonth} clases`, base: pm.base, discount: up < 0 ? -up : 0, surcharge: up > 0 ? up : 0,
    amount: pm.total, detail: { ...i.detail, parcial: { from, ...pm } } };
}

function chargeDetail(i: OwedItem) {
  const pd = (i.detail as { parcial?: { from: string; classes: number; classesInMonth: number; perClass: number; base: number; surchargeBps: number; full: boolean } }).parcial;
  if (pd) return pd.full ? `Mes completo desde ${pd.from}: ${pd.classesInMonth} clases` :
    `Desde ${pd.from}: ${pd.classes} de ${pd.classesInMonth} clases × ${money(pd.perClass)} = ${money(pd.base)}${pd.surchargeBps ? ` + ${pd.surchargeBps / 100} % por ${pd.classes} clase${pd.classes > 1 ? 's' : ''}` : ''}`;
  const d = i.detail as { adjustments?: { label: string; amount: number }[]; sibling?: number; early?: number; surchargeBps?: number; becaLost?: boolean; paidBefore?: number };
  if (i.kind === 'cambio_plan') return `Diferencia contra lo ya pagado (${money(Number(d.paidBefore ?? 0))})`;
  if (i.kind === 'anualidad') return 'Anualidad del ciclo escolar';
  const parts = [`Precio ${money(i.base)}`];
  for (const a of d.adjustments ?? []) parts.push(`${a.label} ${money(a.amount)}`);
  if (d.sibling) parts.push(`hermanos ${money(d.sibling)}`);
  if (d.early) parts.push(`pronto pago ${money(d.early)}`);
  if (d.becaLost) parts.push('pierde la beca por pagar con recargo');
  if (i.surcharge) parts.push(`recargo ${(d.surchargeBps ?? 0) / 100} % +${money(i.surcharge)}`);
  return parts.join(' · ');
}

// ---------------------------------------------------------------- Recibo
function Receipt({ saleId, onNew }: { saleId: string; onNew: () => void }) {
  const { companies } = useAuth();
  const [s, setS] = useState<Sale | null>(null); const [lines, setLines] = useState<Line[]>([]); const [pays, setPays] = useState<(Pay & { name: string })[]>([]);
  const [student, setStudent] = useState<string>(''); const [co, setCo] = useState('');
  useEffect(() => {
    (async () => {
      const r = await supabase.from('sales').select('*').eq('id', saleId).single(); const sale = r.data as Sale & { company_id: string }; setS(sale); setCo(sale.company_id);
      const [l, p, m] = await Promise.all([supabase.from('sale_lines').select('*').eq('sale_id', saleId), supabase.from('sale_payments').select('*').eq('sale_id', saleId).order('paid_at'),
        supabase.from('payment_methods').select('id,name')]);
      setLines((l.data as Line[]) ?? []); setPays(((p.data as Pay[]) ?? []).map(x => ({ ...x, name: (m.data ?? []).find(y => y.id === x.payment_method_id)?.name ?? '' })));
      if (sale.student_id) { const st = await supabase.from('students').select('full_name').eq('id', sale.student_id).single(); setStudent(st.data?.full_name ?? ''); }
    })();
  }, [saleId]);
  if (!s) return null;
  return (
    <div className="mx-auto max-w-md space-y-3 rounded-xl bg-white p-6 text-sm shadow-sm print:shadow-none">
      <div className="text-center"><p className="font-semibold">{companies.find(c => c.id === co)?.trade_name}</p><p className="text-xs text-slate-500">Recibo F {s.folio} · {new Date(s.sold_at).toLocaleString('es-MX')}</p>
        <p>{student || s.customer_name || 'Venta de mostrador'}</p></div>
      <table className="w-full"><tbody>{lines.map((l, i) => <tr key={i} className="border-t align-top"><td className="py-1">{l.description}
        {(l.discount_cents > 0 || l.surcharge_cents > 0) && <span className="block text-xs text-slate-500">{money(l.base_cents)}{l.discount_cents ? ` − ${money(l.discount_cents)}` : ''}{l.surcharge_cents ? ` + recargo ${money(l.surcharge_cents)}` : ''}</span>}</td>
        <td className="py-1 text-right">{money(l.amount_cents)}</td></tr>)}
        <tr className="border-t font-bold"><td className="py-1">Total</td><td className="py-1 text-right">{money(s.total_cents)}</td></tr>
        {pays.map((p, i) => <tr key={i} className="text-xs text-slate-600"><td>{p.receipt_no ? `Recibo de pago N° ${p.receipt_no} · ` : ''}{p.is_installment ? `Abono ${p.paid_on} · ` : ''}{p.name}{p.reference ? ` · ${p.reference}` : ''}</td><td className="text-right">{money(p.amount_cents)}</td></tr>)}
        {pays.reduce((n, p) => n + Number(p.amount_cents), 0) < s.total_cents && <tr className="font-semibold text-red-700"><td className="pt-1">Saldo pendiente</td>
          <td className="pt-1 text-right">{money(s.total_cents - pays.reduce((n, p) => n + Number(p.amount_cents), 0))}</td></tr>}</tbody></table>
      {s.cancelled_at && <p className="rounded bg-red-50 p-2 text-center text-xs text-red-700">CANCELADO · {s.cancel_reason}{s.cancelled_name ? ` · autorizó ${s.cancelled_name}` : ''}</p>}
      <p className="text-center text-xs text-slate-500">Atendió: {s.seller_name}</p>
      <div className="flex justify-center gap-2 print:hidden"><button className="rounded-lg border px-3 py-2" onClick={() => window.print()}>Imprimir</button><button className={btn} onClick={onNew}>Nuevo cobro</button></div>
    </div>
  );
}

// ---------------------------------------------------------------- Hoy · flujo de caja
function Today({ co, methods }: { co: string; methods: Method[] }) {
  const { can, user } = useAuth();
  const [date, setDate] = useState(todayMx()); const [sales, setSales] = useState<Sale[]>([]); const [lines, setLines] = useState<Line[]>([]); const [pays, setPays] = useState<Pay[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]); const [names, setNames] = useState<Record<string, string>>({}); const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [s, ss, pt] = await Promise.all([supabase.from('sales').select('*').eq('company_id', co).eq('sold_on', date).order('folio', { ascending: false }),
      supabase.from('cash_sessions').select('*').eq('company_id', co).eq('opened_on', date).order('opened_at'),
      supabase.from('sale_payments').select('sale_id, sales!inner(company_id)').eq('paid_on', date).eq('sales.company_id', co)]);
    const todays = (pt.data ?? []) as { sale_id: string }[];
    // recibos de otros días que recibieron abono este día
    const extraIds = [...new Set(todays.map(p => p.sale_id))].filter(id => !((s.data as Sale[]) ?? []).some(x => x.id === id));
    const older = extraIds.length ? ((await supabase.from('sales').select('*').in('id', extraIds)).data as Sale[]) ?? [] : [];
    const list = [...((s.data as Sale[]) ?? []), ...older]; setSales(list); setSessions((ss.data as Session[]) ?? []);
    const ids = list.map(x => x.id);
    const [l, p] = ids.length ? await Promise.all([supabase.from('sale_lines').select('*').in('sale_id', ids), supabase.from('sale_payments').select('*').in('sale_id', ids)]) : [{ data: [] }, { data: [] }];
    setLines((l.data as Line[]) ?? []); setPays((p.data as Pay[]) ?? []);
    const st = [...new Set(list.map(x => x.student_id).filter(Boolean))] as string[];
    if (st.length) { const r = await supabase.from('students').select('id,full_name').in('id', st); setNames(Object.fromEntries((r.data ?? []).map(x => [x.id, x.full_name]))); }
  }, [co, date]);
  useEffect(() => { load(); }, [load]);
  const authorizer = can('cashbox', 'configure');
  async function cancel(s: Sale) {
    if (authorizer) {
      let reason: string | null = s.cancel_request_reason ?? null;
      if (s.cancel_requested_at) { if (!confirm(`¿Autorizar la cancelación del recibo F ${s.folio}? Motivo: ${s.cancel_request_reason}`)) return; }
      else { reason = prompt(`Motivo para cancelar el recibo F ${s.folio}:`); if (!reason) return; }
      const { error } = await supabase.rpc('cancel_sale', { p_sale: s.id, p_reason: reason }); if (error) setMsg(error.message); else load();
    } else {
      const reason = prompt(`¿Por qué hay que cancelar el recibo F ${s.folio}? (lo autoriza dirección)`); if (!reason) return;
      const { error } = await supabase.rpc('request_cancel_sale', { p_sale: s.id, p_reason: reason }); if (error) setMsg(error.message); else load();
    }
  }
  async function reject(s: Sale) { const { error } = await supabase.rpc('reject_cancel_sale', { p_sale: s.id }); if (error) setMsg(error.message); else load(); }
  const valid = sales.filter(s => !s.cancelled_at); const vIds = new Set(valid.map(s => s.id));
  const dayPays = pays.filter(p => vIds.has(p.sale_id) && (p.paid_on ?? date) === date);   // flujo de caja: lo que entró este día
  const byMethod = methods.map(m => ({ m, total: dayPays.filter(p => p.payment_method_id === m.id).reduce((n, p) => n + Number(p.amount_cents), 0) })).filter(x => x.total);
  const abonos = dayPays.filter(p => p.is_installment).reduce((n, p) => n + Number(p.amount_cents), 0);
  const soldToday = valid.filter(s => (s.sold_on ?? date) === date);
  const pendingToday = soldToday.reduce((n, s) => n + Number(s.total_cents) - pays.filter(p => p.sale_id === s.id).reduce((m, p) => m + Number(p.amount_cents), 0), 0);
  const byKind = ['mensualidad', 'cambio_plan', 'anualidad', 'producto', 'otro', 'saldo_favor'].map(k => ({ k, total: lines.filter(l => soldToday.some(s => s.id === l.sale_id) && l.kind === k).reduce((n, l) => n + Number(l.amount_cents), 0) })).filter(x => x.total);
  const requests = sales.filter(s => s.cancel_requested_at && !s.cancelled_at);
  const KIND: Record<string, string> = { mensualidad: 'Mensualidades', cambio_plan: 'Cambios de plan', anualidad: 'Anualidades', producto: 'Productos', otro: 'Otros', saldo_favor: 'Saldo a favor (anticipos)' };
  const cashIds = new Set(methods.filter(m => m.kind === 'efectivo').map(m => m.id));
  const cashOf = (sess: Session) => pays.filter(p => cashIds.has(p.payment_method_id) && vIds.has(p.sale_id) && p.session_id === sess.id).reduce((n, p) => n + Number(p.amount_cents), 0);
  // Comprobantes: cada transferencia o tarjeta del día con el suyo; cada corte con su foto firmada
  const needProof = dayPays.filter(p => ['transferencia', 'tarjeta'].includes(methods.find(m => m.id === p.payment_method_id)?.kind ?? '') && methods.find(m => m.id === p.payment_method_id)?.name !== 'Saldo a favor');
  const [proofCount, setProofCount] = useState<Record<string, { n: number; pending: number }>>({});
  useEffect(() => {
    const ids = [...needProof.map(p => p.id!), ...sessions.map(x => x.id)].filter(Boolean);
    if (!ids.length) { setProofCount({}); return; }
    supabase.from('proofs').select('target_id,kind,verified_at').in('target_id', ids).is('voided_at', null).then(r => {
      const out: Record<string, { n: number; pending: number }> = {};
      for (const x of (r.data ?? []) as { target_id: string; kind: string; verified_at: string | null }[]) { const o = (out[x.target_id] ??= { n: 0, pending: 0 }); o.n++; if (x.kind === 'transferencia' && !x.verified_at) o.pending++; }
      setProofCount(out);
    });
  }, [needProof.map(p => p.id).join(','), sessions.map(x => x.id).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const missing = needProof.filter(p => !proofCount[p.id!]?.n).length;
  const toVerify = needProof.reduce((n, p) => n + (proofCount[p.id!]?.pending ?? 0), 0);
  const cutsMissing = sessions.filter(x => x.closed_at && !proofCount[x.id]?.n).length;
  const [showProofs, setShowProofs] = useState(false);
  if (open) return <div className="space-y-2"><button className="text-sm text-brand" onClick={() => setOpen(null)}>← Regresar</button><Receipt saleId={open} onNew={() => setOpen(null)} /></div>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3"><input type="date" className={field} value={date} max={todayMx()} onChange={e => setDate(e.target.value)} />
        <span className="text-lg font-semibold">Entró {money(dayPays.reduce((n, p) => n + Number(p.amount_cents), 0))}</span>
        <span className="text-sm text-slate-500">{soldToday.length} recibos{abonos ? ` · abonos a recibos anteriores ${money(abonos)}` : ''}{pendingToday > 0 ? ` · quedó a deber ${money(pendingToday)}` : ''}</span>
        <button className="ml-auto rounded-lg border px-3 py-2 text-sm print:hidden" onClick={() => window.print()}>Imprimir corte</button></div>
      {(missing > 0 || toVerify > 0 || cutsMissing > 0) && <div className="flex flex-wrap items-center gap-3 rounded-xl border-2 border-red-200 bg-red-50 p-3 text-sm text-red-800">
        {missing > 0 && <span>📎 <b>{missing}</b> pagos con tarjeta o transferencia sin comprobante</span>}
        {toVerify > 0 && <span>🏦 <b>{toVerify}</b> transferencias por verificar</span>}
        {cutsMissing > 0 && <span>🧾 <b>{cutsMissing}</b> cortes sin foto firmada</span>}
        <button className="ml-auto rounded-lg border border-red-300 bg-white px-3 py-1 text-xs" onClick={() => setShowProofs(true)}>Revisar comprobantes</button></div>}
      {(showProofs || (needProof.length > 0 && !missing && !toVerify)) && <details open={showProofs} className="rounded-xl bg-white p-3 text-sm shadow-sm">
        <summary className="cursor-pointer font-semibold">Comprobantes del día ({needProof.length} pagos · {sessions.length} cajas)</summary>
        <div className="mt-2 space-y-2">
          {needProof.map(p => { const sale = sales.find(x => x.id === p.sale_id); return <div key={p.id} className="grid gap-1 border-t pt-2 sm:grid-cols-[14rem_1fr]">
            <div className="text-xs"><b>Recibo {p.receipt_no ?? '—'}</b> · F {sale?.folio}<span className="block">{sale?.student_id ? <PersonLink kind="student" id={sale.student_id}>{names[sale.student_id]}</PersonLink> : sale?.customer_name ?? 'Mostrador'}</span>
              <span className="block">{methods.find(m => m.id === p.payment_method_id)?.name} {money(p.amount_cents)}{p.reference ? ` · ${p.reference}` : ''}</span></div>
            <ProofBox company={co} t={{ target: 'sale_payment', targetId: p.id! }} kinds={[methods.find(m => m.id === p.payment_method_id)?.kind === 'tarjeta' ? 'tarjeta' : 'transferencia', 'otro']} compact /></div>; })}
          {sessions.map(x => <div key={x.id} className="grid gap-1 border-t pt-2 sm:grid-cols-[14rem_1fr]">
            <div className="text-xs"><b>Caja de {x.opened_name}</b><span className="block">{x.closed_at ? (x.auto_closed ? 'se cerró sola' : 'cerrada') : 'abierta'}</span></div>
            <ProofBox company={co} t={{ target: 'cash_session', targetId: x.id }} kinds={['corte', 'recibo_firmado', 'otro']} compact /></div>)}
        </div></details>}
      {authorizer && requests.length > 0 && <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-3 text-sm">
        <h4 className="font-semibold">Cancelaciones por autorizar</h4>
        {requests.map(s => <p key={s.id} className="flex flex-wrap items-center gap-2">F {s.folio} · {money(s.total_cents)} · pidió {s.cancel_requested_name}: "{s.cancel_request_reason}"
          <button className="rounded bg-red-600 px-2 py-0.5 text-xs text-white" onClick={() => cancel(s)}>Autorizar</button><button className="text-xs text-slate-600" onClick={() => reject(s)}>Rechazar</button></p>)}</div>}
      <div className="grid gap-3 md:grid-cols-3">
        <div className="rounded-xl bg-white p-4 text-sm shadow-sm"><h4 className="mb-1 font-semibold">Por forma de pago</h4>
          {byMethod.map(x => <p key={x.m.id} className="flex justify-between"><span>{x.m.name}</span><b>{money(x.total)}</b></p>)}{!byMethod.length && <p className="text-slate-400">Sin cobros.</p>}</div>
        <div className="rounded-xl bg-white p-4 text-sm shadow-sm"><h4 className="mb-1 font-semibold">Por concepto</h4>
          {byKind.map(x => <p key={x.k} className="flex justify-between"><span>{KIND[x.k]}</span><b>{money(x.total)}</b></p>)}</div>
        <div className="rounded-xl bg-white p-4 text-sm shadow-sm"><h4 className="mb-1 font-semibold">Cajas</h4>
          {sessions.map(s => { const exp = Number(s.opening_cents) + cashOf(s); return <div key={s.id} className="border-t py-1 first:border-0">
            <p className="flex justify-between"><span>{s.opened_name}</span><span className="text-xs">{s.closed_at ? (s.auto_closed ? 'cerrada sola' : 'cerrada') : 'abierta'}</span></p>
            <p className="text-xs text-slate-500">Fondo {money(s.opening_cents)} + efectivo {money(cashOf(s))} = {money(exp)}{s.counted_cents != null ? ` · contó ${money(s.counted_cents)} (${s.counted_cents - exp >= 0 ? '+' : ''}${money(s.counted_cents - exp)})` : ''}</p></div>; })}
          {!sessions.length && <p className="text-slate-400">Nadie abrió caja.</p>}</div>
      </div>
      <div className="overflow-x-auto rounded-xl bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Folio</th><th className="px-3 py-2">Hora</th><th className="px-3 py-2">Alumna / cliente</th>
            <th className="px-3 py-2">Concepto</th><th className="px-3 py-2">Pago</th><th className="px-3 py-2 text-right">Total</th><th className="px-3 py-2">Cobró</th><th className="px-3 py-2"></th></tr></thead>
          <tbody>{sales.map(s => <tr key={s.id} className={`border-t ${s.cancelled_at ? 'text-slate-400 line-through' : ''}`}>
            <td className="px-3 py-1.5"><button className="text-brand" onClick={() => setOpen(s.id)}>F {s.folio}</button></td>
            <td className="px-3 py-1.5">{new Date(s.sold_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}</td>
            <td className="px-3 py-1.5">{s.student_id ? <PersonLink kind="student" id={s.student_id}>{names[s.student_id] ?? '…'}</PersonLink> : s.customer_name ?? 'Mostrador'}</td>
            <td className="px-3 py-1.5 text-xs">{lines.filter(l => l.sale_id === s.id).map(l => l.description).join(' · ')}{s.cancelled_at && <span className="block no-underline">Cancelada: {s.cancel_reason}</span>}</td>
            <td className="px-3 py-1.5 text-xs">{pays.filter(p => p.sale_id === s.id && (p.paid_on ?? date) === date).map(p => `${methods.find(m => m.id === p.payment_method_id)?.name} ${money(p.amount_cents)}`).join(', ')}</td>
            <td className="px-3 py-1.5 text-right">{money(s.total_cents)}{(() => { const pd = pays.filter(p => p.sale_id === s.id).reduce((n, p) => n + Number(p.amount_cents), 0); return pd < s.total_cents && !s.cancelled_at ? <span className="block text-xs text-red-700">debe {money(s.total_cents - pd)}</span> : null; })()}
              {(s.sold_on ?? date) !== date && <span className="block text-xs text-slate-500">abono · recibo del {s.sold_on}</span>}</td><td className="px-3 py-1.5 text-xs">{s.seller_name}</td>
            <td className="px-3 py-1.5 text-right text-xs">{!s.cancelled_at && (s.cancel_requested_at
              ? <span className="text-amber-700">cancelación pedida{authorizer && <button className="ml-1 text-red-600" onClick={() => cancel(s)}>Autorizar</button>}</span>
              : (authorizer || can('cashbox', 'edit')) && <button className="text-red-600" onClick={() => cancel(s)}>{authorizer ? 'Cancelar' : 'Pedir cancelación'}</button>)}</td>
          </tr>)}
            {!sales.length && <tr><td colSpan={8} className="px-3 py-6 text-center text-slate-400">Sin ventas este día.</td></tr>}</tbody>
        </table>
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <p className="text-xs text-slate-500">Esto es el flujo de caja: el dinero que entró este día, incluidos los abonos a recibos de otros días. Una mensualidad pagada por adelantado entra completa hoy aunque corresponda a otro mes.
        {!authorizer && ' Las cancelaciones las autoriza quien tenga permiso de Caja → Configurar.'}</p>
    </div>
  );
}

// ---------------------------------------------------------------- Cerrar caja
function CloseCash({ session, methods, onDone }: { session: Session; methods: Method[]; onDone: () => void }) {
  const [cash, setCash] = useState(0); const [counted, setCounted] = useState(''); const [note, setNote] = useState(''); const [msg, setMsg] = useState<string | null>(null);
  const [photos, setPhotos] = useState<File[]>([]); const [busy, setBusy] = useState(false);
  useEffect(() => {
    (async () => {
      const cashIds = methods.filter(m => m.kind === 'efectivo').map(m => m.id);
      const p = await supabase.from('sale_payments').select('amount_cents,payment_method_id,sales!inner(cancelled_at)').eq('session_id', session.id).is('sales.cancelled_at', null);
      setCash((p.data ?? []).filter(x => cashIds.includes(x.payment_method_id)).reduce((n, x) => n + Number(x.amount_cents), 0));
    })();
  }, [session.id, methods]);
  const expected = Number(session.opening_cents) + cash; const diff = counted ? toCents(counted) - expected : 0;
  async function close() {
    if (!photos.length) return setMsg('Sube la foto del corte firmado para cerrar la caja.');
    setBusy(true); setMsg(null);
    try { for (const f of photos) await addProof(session.company_id, { target: 'cash_session', targetId: session.id }, { kind: 'corte', file: f, amountCents: counted ? toCents(counted) : null }); }
    catch (e) { setBusy(false); return setMsg((e as Error).message); }
    const { error } = await supabase.rpc('close_cash', { p_session: session.id, p_counted: counted ? toCents(counted) : null, p_note: note });
    setBusy(false); if (error) setMsg(error.message); else onDone();
  }
  return (
    <div className="space-y-2 rounded-xl border-2 border-red-200 bg-white p-4 text-sm shadow-sm">
      <h3 className="font-semibold">Cerrar caja</h3>
      <p>Fondo {money(session.opening_cents)} + efectivo cobrado {money(cash)} = <b>debe haber {money(expected)}</b></p>
      <div className="flex flex-wrap items-end gap-2"><label className="text-xs">Efectivo contado<input autoFocus className={`${field} block w-32`} value={counted} onChange={e => setCounted(e.target.value)} /></label>
        <label className="grow text-xs">Nota<input className={`${field} block w-full`} value={note} onChange={e => setNote(e.target.value)} placeholder="Retiros, diferencias…" /></label>
        <label className={`cursor-pointer rounded-lg border px-3 py-2 text-xs ${photos.length ? 'border-green-400 text-green-700' : 'border-red-300 text-red-700'}`}>📷 {photos.length ? `${photos.length} foto(s) del corte` : 'Foto del corte firmado (obligatoria)'}
          <input type="file" multiple accept="image/*,application/pdf" className="hidden" onChange={e => setPhotos([...photos, ...(e.target.files ? [...e.target.files] : [])])} /></label>
        <button disabled={busy} className="rounded-lg bg-red-600 px-4 py-2 text-white disabled:opacity-50" onClick={close}>{busy ? 'Subiendo…' : 'Cerrar caja'}</button><button className="text-slate-500" onClick={onDone}>Cancelar</button></div>
      {counted && <p className={diff === 0 ? 'text-green-700' : 'text-amber-700'}>{diff === 0 ? 'Cuadra exacto.' : diff > 0 ? `Sobran ${money(diff)}` : `Faltan ${money(-diff)}`}</p>}
      {msg && <p className="text-red-700">{msg}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- Adeudos
function Debts({ co }: { co: string }) {
  const [rows, setRows] = useState<{ id: string; name: string; items: OwedItem[] }[] | null>(null); const [q, setQ] = useState('');
  const [msg, setMsg] = useState<string | null>(null); const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    setRows(null);
    (async () => {
      const subs = await supabase.from('subscriptions').select('student_id').eq('company_id', co).is('cancelled_at', null).not('student_id', 'is', null);
      const ids = [...new Set((subs.data ?? []).map(x => x.student_id as string))];
      const r = await computeOwed({ company: co, studentIds: ids }); if (r.error) setMsg(r.error);
      const st = ids.length ? await supabase.from('students').select('id,full_name').in('id', ids) : { data: [] };
      const nm = new Map((st.data ?? []).map(x => [x.id, x.full_name]));
      const b = await supabase.from('sale_balances').select('*').eq('company_id', co).gt('balance_cents', 0);
      const bals = ((b.data as Bal[]) ?? []).filter(x => x.student_id);
      const allIds = [...new Set([...ids, ...bals.map(x => x.student_id as string)])];
      const missing = allIds.filter(id => !nm.has(id));
      if (missing.length) { const m2 = await supabase.from('students').select('id,full_name').in('id', missing); for (const x of m2.data ?? []) nm.set(x.id, x.full_name); }
      const balItems = (id: string): OwedItem[] => bals.filter(x => x.student_id === id).map(x => ({ key: `bal|${x.sale_id}`, kind: 'mensualidad', studentId: id, description: `Saldo del recibo F ${x.folio}`,
        base: Number(x.balance_cents), discount: 0, surcharge: 0, amount: Number(x.balance_cents), detail: { folio: x.folio }, overdue: true, future: false }));
      setRows(allIds.map(id => ({ id, name: nm.get(id) ?? '', items: [...r.items.filter(i => i.studentId === id), ...balItems(id)] })).filter(x => x.items.length).sort((a, b) => b.items.reduce((n, i) => n + i.amount, 0) - a.items.reduce((n, i) => n + i.amount, 0)));
    })();
  }, [co]);
  if (!rows) return <p className="text-sm text-slate-400">Calculando adeudos…</p>;
  const list = rows.filter(r => !q || r.name.toLowerCase().includes(q.toLowerCase()));
  const card = openId && <StudentCardById id={openId} onClose={() => setOpenId(null)} />;
  const total = rows.reduce((n, r) => n + r.items.reduce((m, i) => m + i.amount, 0), 0);
  return (
    <div className="space-y-3">
      {card}
      <div className="flex flex-wrap items-center gap-3"><input className={field} placeholder="Buscar alumna" value={q} onChange={e => setQ(e.target.value)} />
        <span className="text-sm">{rows.length} alumnas deben <b>{money(total)}</b> hoy (con recargos del día)</span>
        <span className="ml-auto flex gap-2 print:hidden"><button className="rounded-lg border px-3 py-2 text-sm" disabled={!rows.length} onClick={() => exportDebts(list)}>⬇ Exportar a Excel</button>
          <button className="rounded-lg border px-3 py-2 text-sm" onClick={() => window.print()}>Imprimir</button></span></div>
      <div className="overflow-x-auto rounded-xl bg-white shadow-sm">
        <table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Alumna</th><th className="px-3 py-2">Debe</th><th className="px-3 py-2 text-right">Total hoy</th></tr></thead>
          <tbody>{list.map(r => <tr key={r.id} className="border-t align-top"><td className="px-3 py-1.5 font-medium"><button className="text-left hover:text-brand hover:underline" onClick={() => setOpenId(r.id)}>{r.name}</button></td>
            <td className="px-3 py-1.5 text-xs">{r.items.map(i => <span key={i.key} className={`mr-2 inline-block ${i.overdue ? 'text-red-700' : ''}`}>{i.key.startsWith('bal|') ? i.description : i.kind === 'anualidad' ? `Anualidad ${i.year}` : `${i.kind === 'cambio_plan' ? 'Cambio de plan ' : ''}${monthName(i.month!.slice(0, 7))}`} {money(i.amount)}</span>)}</td>
            <td className="px-3 py-1.5 text-right font-semibold">{money(r.items.reduce((n, i) => n + i.amount, 0))}</td></tr>)}
            {!list.length && <tr><td colSpan={3} className="px-3 py-6 text-center text-green-700">Nadie debe.</td></tr>}</tbody></table>
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <p className="text-xs text-slate-500">Cuenta las mensualidades desde el mes en que se empezó a cobrar en este sistema (Cobranza → Reglas). En rojo, meses vencidos.</p>
    </div>
  );
}

/** Adeudos a Excel: hoja con una alumna por renglón (con teléfono del tutor) y hoja con cada concepto. */
async function exportDebts(list: { id: string; name: string; items: OwedItem[] }[]) {
  const ids = list.map(r => r.id); const info = new Map<string, { evo_id: string | null; guardian_name: string | null; guardian_phone: string | null; phone: string | null }>();
  for (let i = 0; i < ids.length; i += 300) {
    const r = await supabase.from('students').select('id,evo_id,guardian_name,guardian_phone,phone').in('id', ids.slice(i, i + 300));
    for (const x of (r.data ?? []) as { id: string; evo_id: string | null; guardian_name: string | null; guardian_phone: string | null; phone: string | null }[]) info.set(x.id, x);
  }
  const label = (i: OwedItem) => i.key.startsWith('bal|') ? i.description : i.kind === 'anualidad' ? `Anualidad ${i.year}` : `${i.kind === 'cambio_plan' ? 'Cambio de plan ' : ''}${monthName(i.month!.slice(0, 7))}`;
  const sum = (it: OwedItem[]) => it.reduce((n, i) => n + i.amount, 0);
  await downloadXlsx(`Adeudos_${stamp()}`, [
    { name: 'Adeudos', head: ['Alumna', 'ID EVO', 'Tutor', 'Teléfono del tutor', 'Teléfono', 'Conceptos', 'Vencido', 'Total hoy'],
      rows: list.map(r => { const x = info.get(r.id); return [r.name, x?.evo_id, x?.guardian_name, x?.guardian_phone, x?.phone, r.items.map(label).join(' · '),
        { money: sum(r.items.filter(i => i.overdue)) }, { money: sum(r.items) }]; }) },
    { name: 'Detalle', head: ['Alumna', 'Concepto', 'Base', 'Descuento', 'Recargo', 'Importe', 'Vencido'],
      rows: list.flatMap(r => r.items.map(i => [r.name, label(i), { money: i.base }, { money: i.discount }, { money: i.surcharge }, { money: i.amount }, i.overdue ? 'Sí' : 'No'])) },
  ]);
}

// ---------------------------------------------------------------- Terminales de tarjeta (configuración)
const PROVIDERS: [string, string, string][] = [
  ['bbva', 'BBVA (Bancomer)', 'Terminal bancaria: el folio y la autorización vienen en el voucher.'],
  ['santander', 'Santander', 'Terminal bancaria: el depósito llega con su número de afiliación (9338216 Viñedos, 9338220 Car).'],
  ['banorte', 'Banorte', 'Terminal bancaria.'], ['hsbc', 'HSBC', 'Terminal bancaria.'], ['banamex', 'Banamex', 'Terminal bancaria.'], ['scotiabank', 'Scotiabank', 'Terminal bancaria.'],
  ['clip', 'Clip', 'Tiene API pública: se puede conectar para que el cobro llegue solo.'], ['mercadopago', 'Mercado Pago Point', 'Tiene API pública: se puede conectar.'],
  ['getnet', 'Getnet', 'Terminal de Santander/Getnet.'], ['otro', 'Otro', ''],
];
function Terminals({ co }: { co: string }) {
  interface T { id: string; provider: string; name: string; affiliation: string | null; serial: string | null; mode: string; api_status: string | null; is_active: boolean }
  const [rows, setRows] = useState<T[]>([]); const [msg, setMsg] = useState<string | null>(null);
  const [f, setF] = useState({ provider: 'santander', name: '', affiliation: '', serial: '', mode: 'manual' });
  const load = useCallback(async () => { const r = await supabase.from('card_terminals').select('*').eq('company_id', co).order('name'); setRows((r.data as T[]) ?? []); }, [co]);
  useEffect(() => { load(); }, [load]);
  async function add(e: React.FormEvent) {
    e.preventDefault(); setMsg(null);
    const { error } = await supabase.from('card_terminals').insert({ company_id: co, provider: f.provider, name: f.name.trim(), affiliation: f.affiliation.trim() || null, serial: f.serial.trim() || null, mode: f.mode });
    if (error) setMsg(error.message); else { setF({ ...f, name: '', affiliation: '', serial: '' }); load(); }
  }
  async function patch(t: T, v: Partial<T>) { const { error } = await supabase.from('card_terminals').update(v).eq('id', t.id); if (error) setMsg(error.message); else load(); }
  const pname = (k: string) => PROVIDERS.find(p => p[0] === k)?.[1] ?? k;
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Terminal</th><th className="px-3 py-2">Banco / proveedor</th><th className="px-3 py-2">Afiliación</th>
          <th className="px-3 py-2">Serie</th><th className="px-3 py-2">Conexión</th><th className="px-3 py-2">Activa</th></tr></thead>
        <tbody>{rows.map(t => <tr key={t.id} className={`border-t ${t.is_active ? '' : 'text-slate-400'}`}>
          <td className="px-3 py-1.5 font-medium">{t.name}</td><td className="px-3 py-1.5">{pname(t.provider)}</td><td className="px-3 py-1.5">{t.affiliation ?? '—'}</td><td className="px-3 py-1.5">{t.serial ?? '—'}</td>
          <td className="px-3 py-1.5 text-xs">{t.mode === 'api' ? <span className="rounded bg-amber-100 px-1 text-amber-800">API · {t.api_status ?? 'pendiente de conectar'}</span> : 'Manual (autorización del voucher)'}</td>
          <td className="px-3 py-1.5"><input type="checkbox" checked={t.is_active} onChange={e => patch(t, { is_active: e.target.checked })} /></td></tr>)}
          {!rows.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">Sin terminales. Agrega las de esta sucursal.</td></tr>}</tbody></table></div>
      <form onSubmit={add} className="flex flex-wrap items-end gap-2 rounded-xl bg-white p-4 shadow-sm">
        <label className="text-xs">Banco / proveedor<select className={`${field} block`} value={f.provider} onChange={e => setF({ ...f, provider: e.target.value })}>{PROVIDERS.map(p => <option key={p[0]} value={p[0]}>{p[1]}</option>)}</select></label>
        <label className="text-xs">Nombre<input required className={`${field} block w-44`} placeholder="Recepción Viñedos" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
        <label className="text-xs">No. de afiliación<input className={`${field} block w-32`} value={f.affiliation} onChange={e => setF({ ...f, affiliation: e.target.value })} /></label>
        <label className="text-xs">Serie<input className={`${field} block w-32`} value={f.serial} onChange={e => setF({ ...f, serial: e.target.value })} /></label>
        <label className="text-xs">Conexión<select className={`${field} block`} value={f.mode} onChange={e => setF({ ...f, mode: e.target.value })}><option value="manual">Manual</option><option value="api">API del proveedor</option></select></label>
        <button className="rounded-xl bg-brand px-4 py-2 text-sm text-white">Agregar</button>
        <p className="w-full text-xs text-slate-500">{PROVIDERS.find(p => p[0] === f.provider)?.[2]}</p>
      </form>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
        <p><b>Manual:</b> en cada cobro con tarjeta se elige la terminal y se escribe el número de autorización del voucher (obligatorio); opcional, la foto del voucher. Con la afiliación se cruza contra el estado de cuenta al conciliar.</p>
        <p className="mt-1"><b>API:</b> el cobro se manda a la terminal y la autorización regresa sola. Se conecta proveedor por proveedor con las credenciales que da cada uno; las claves se guardan como secreto del servidor, nunca en esta tabla.</p>
      </div>
    </div>
  );
}

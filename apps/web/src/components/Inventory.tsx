import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { usePersisted } from '../lib/usePersisted';
import { formatMXN } from '../lib/money';
import { ModuleTabs } from './ui';

// Inventario de uniformes y productos por talla: existencias, entradas, movimientos y conteo mensual.
// Las ventas de Caja descuentan solas; si se cancela la venta, regresan solas.
const field = 'rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand';
const btn = 'rounded-xl bg-brand px-4 py-2 text-sm font-medium text-white shadow-sm disabled:opacity-50';
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const ml = (ym: string) => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
interface P { id: string; name: string; category: string; price_cents: number; cost_cents: number | null; sizes: string[]; track_stock: boolean; min_stock: number | null; is_active: boolean }
interface L { product_id: string; size: string; qty: number }
interface M { id: string; product_id: string; size: string; qty: number; kind: string; sale_id: string | null; note: string | null; author_name: string | null; created_at: string; count_month: string | null }
const KIND: Record<string, string> = { entrada: 'Entrada', venta: 'Venta', cancelacion: 'Venta cancelada', ajuste: 'Ajuste', merma: 'Merma', conteo: 'Conteo mensual' };
const sizesOf = (p: P) => (p.sizes?.length ? p.sizes : ['']);

export default function Inventory() {
  const { companies, companyId, can } = useAuth();
  const [co, setCo] = usePersisted('inv.sucursal', companyId !== 'all' ? companyId : companies[0]?.id ?? '');
  useEffect(() => { if (companyId !== 'all') setCo(companyId); }, [companyId, setCo]);
  const [tab, setTab] = usePersisted('inv.tab', 'existencias');
  const [prods, setProds] = useState<P[]>([]); const [levels, setLevels] = useState<L[]>([]); const [msg, setMsg] = useState<string | null>(null);
  const canEdit = can('billing', 'edit') || can('cashbox', 'configure');
  const load = useCallback(async () => {
    if (!co) return;
    const [p, l] = await Promise.all([supabase.from('products').select('id,name,category,price_cents,cost_cents,sizes,track_stock,min_stock,is_active').eq('company_id', co).is('deleted_at', null).order('category').order('name'),
      supabase.from('stock_levels').select('product_id,size,qty').eq('company_id', co)]);
    if (p.error) setMsg(p.error.message); setProds((p.data as P[]) ?? []); setLevels((l.data as L[]) ?? []);
  }, [co]);
  useEffect(() => { load(); }, [load]);
  const qty = (pid: string, size: string) => levels.find(l => l.product_id === pid && l.size === size)?.qty ?? 0;
  const tabs: [string, string][] = [['existencias', 'Existencias'], ['entrada', 'Registrar entrada'], ['conteo', 'Conteo mensual'], ['movimientos', 'Movimientos']];
  const settings: [string, string][] = can('billing', 'configure') ? [['productos', 'Qué productos llevan inventario']] : [];
  return (
    <div className="space-y-4">
      <ModuleTabs id="inventario" tabs={tabs} settings={settings} value={tab} onChange={setTab} right={
        <select className={field} value={co} onChange={e => setCo(e.target.value)}>{companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}</select>} />
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {tab === 'existencias' && <Stock prods={prods.filter(p => p.track_stock)} qty={qty} onSetup={() => setTab('productos')} canEdit={canEdit} />}
      {tab === 'entrada' && <Entry co={co} prods={prods.filter(p => p.track_stock)} qty={qty} canEdit={canEdit} onDone={load} />}
      {tab === 'conteo' && <Count co={co} prods={prods.filter(p => p.track_stock)} qty={qty} canEdit={canEdit} onDone={load} />}
      {tab === 'movimientos' && <Moves co={co} prods={prods} />}
      {tab === 'productos' && <Setup prods={prods} onDone={load} />}
    </div>
  );
}

function Stock({ prods, qty, onSetup, canEdit }: { prods: P[]; qty: (p: string, s: string) => number; onSetup: () => void; canEdit: boolean }) {
  if (!prods.length) return <p className="rounded-2xl border border-dashed bg-white p-6 text-center text-sm text-slate-500">Ningún producto lleva inventario todavía.
    {canEdit && <button className="ml-1 text-brand" onClick={onSetup}>Elige cuáles y sus tallas</button>}</p>;
  const value = prods.reduce((n, p) => n + sizesOf(p).reduce((m, z) => m + Math.max(0, qty(p.id, z)) * (p.cost_cents ?? 0), 0), 0);
  const low = prods.flatMap(p => sizesOf(p).filter(z => qty(p.id, z) <= (p.min_stock ?? 0)).map(z => `${p.name}${z ? ` ${z}` : ''}`));
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Piezas en existencia</p><p className="text-xl font-semibold">{prods.reduce((n, p) => n + sizesOf(p).reduce((m, z) => m + Math.max(0, qty(p.id, z)), 0), 0)}</p></div>
        <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Valor a costo</p><p className="text-xl font-semibold">{formatMXN(value)}</p><p className="text-xs text-slate-400">de los productos con costo capturado</p></div>
        <div className={`rounded-2xl p-3 shadow-sm ${low.length ? 'bg-amber-50' : 'bg-white'}`}><p className="text-xs text-slate-500">Por surtir (en el mínimo o abajo)</p><p className="text-xl font-semibold">{low.length}</p>
          <p className="truncate text-xs text-amber-800" title={low.join(', ')}>{low.slice(0, 4).join(', ')}{low.length > 4 ? '…' : ''}</p></div>
      </div>
      <div className="space-y-2">{prods.map(p => <div key={p.id} className="rounded-2xl bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-baseline gap-2"><b>{p.name}</b><span className="text-xs text-slate-500">{formatMXN(p.price_cents)}{p.min_stock ? ` · mínimo ${p.min_stock}` : ''}</span>
          <span className="ml-auto text-sm">Total <b>{sizesOf(p).reduce((n, z) => n + qty(p.id, z), 0)}</b></span></div>
        <div className="mt-2 flex flex-wrap gap-2">{sizesOf(p).map(z => { const q = qty(p.id, z); return <span key={z} className={`rounded-lg px-2.5 py-1 text-sm ${q < 0 ? 'bg-red-100 text-red-700' : q <= (p.min_stock ?? 0) ? 'bg-amber-100 text-amber-800' : 'bg-slate-100'}`}>
          {z ? <span className="mr-1 text-xs text-slate-500">{z}</span> : null}<b>{q}</b></span>; })}</div>
      </div>)}</div>
      <p className="text-xs text-slate-500">Las ventas en Caja descuentan solas (con su talla) y, si la venta se cancela, la pieza regresa. Un número en rojo quiere decir que se vendió más de lo que se había registrado: registra la entrada o haz el conteo.</p>
    </div>
  );
}

function Entry({ co, prods, qty, canEdit, onDone }: { co: string; prods: P[]; qty: (p: string, s: string) => number; canEdit: boolean; onDone: () => void }) {
  const [pid, setPid] = useState(''); const [kind, setKind] = useState<'entrada' | 'ajuste' | 'merma'>('entrada'); const [q, setQ] = useState<Record<string, string>>({});
  const [note, setNote] = useState(''); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const p = prods.find(x => x.id === pid);
  if (!canEdit) return <p className="text-sm text-slate-500">No tienes permiso para registrar movimientos.</p>;
  async function save(e: React.FormEvent) {
    e.preventDefault(); if (!p) return; setMsg(null);
    const rows = sizesOf(p).map(z => ({ z, n: parseInt(q[z] || '0', 10) || 0 })).filter(r => r.n !== 0)
      .map(r => ({ company_id: co, product_id: p.id, size: r.z, qty: kind === 'entrada' ? Math.abs(r.n) : kind === 'merma' ? -Math.abs(r.n) : r.n, kind, note: note.trim() || null }));
    if (!rows.length) return setMsg('Escribe cuántas piezas.');
    setBusy(true); const { error } = await supabase.from('stock_moves').insert(rows); setBusy(false);
    if (error) return setMsg(error.message); setQ({}); setNote(''); setMsg(`Listo: ${rows.reduce((n, r) => n + r.qty, 0)} piezas.`); onDone();
  }
  return (
    <form onSubmit={save} className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-end gap-2">
        <div className="inline-flex overflow-hidden rounded-xl border">{([['entrada', 'Entrada (compra / maquila)'], ['ajuste', 'Ajuste'], ['merma', 'Merma']] as const).map(([k, l]) =>
          <button type="button" key={k} onClick={() => setKind(k)} className={`px-3 py-2 text-sm ${kind === k ? 'bg-brand text-white' : ''}`}>{l}</button>)}</div>
        <label className="text-xs">Producto<select required className={`${field} block`} value={pid} onChange={e => { setPid(e.target.value); setQ({}); }}><option value="">Elige…</option>
          {prods.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      </div>
      {p && <div className="flex flex-wrap gap-2">{sizesOf(p).map(z => <label key={z} className="text-xs">{z || 'Piezas'} <span className="text-slate-400">(hay {qty(p.id, z)})</span>
        <input inputMode="numeric" className={`${field} block w-24`} placeholder={kind === 'ajuste' ? '+/−' : '0'} value={q[z] ?? ''} onChange={e => setQ({ ...q, [z]: e.target.value })} /></label>)}</div>}
      <label className="block text-xs">{kind === 'entrada' ? 'Nota (proveedor, factura…)' : 'Motivo (obligatorio)'}<input required={kind !== 'entrada'} minLength={kind !== 'entrada' ? 3 : 0} className={`${field} block w-full`} value={note} onChange={e => setNote(e.target.value)} /></label>
      <div className="flex items-center gap-2"><button disabled={busy || !p} className={btn}>Guardar</button>{msg && <span className="text-sm text-slate-600">{msg}</span>}</div>
      <p className="text-xs text-slate-500">El costo de la compra se registra en Gastos y utilidad (ligado al producto) para que salga su utilidad. Aquí solo se cuentan piezas.</p>
    </form>
  );
}

function Count({ co, prods, qty, canEdit, onDone }: { co: string; prods: P[]; qty: (p: string, s: string) => number; canEdit: boolean; onDone: () => void }) {
  const [month] = useState(todayMx().slice(0, 7)); const [c, setC] = useState<Record<string, string>>({}); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const rows = useMemo(() => prods.flatMap(p => sizesOf(p).map(z => ({ p, z, key: `${p.id}|${z}`, sys: qty(p.id, z) }))), [prods, qty]);
  const diffs = rows.filter(r => c[r.key] !== undefined && c[r.key] !== '' && parseInt(c[r.key], 10) !== r.sys);
  async function apply() {
    if (!diffs.length) return setMsg('No hay diferencias que aplicar.');
    if (!confirm(`Se registrarán ${diffs.length} diferencias del conteo de ${ml(month)}. ¿Continuar?`)) return;
    setBusy(true); setMsg(null);
    const { error } = await supabase.from('stock_moves').insert(diffs.map(r => ({ company_id: co, product_id: r.p.id, size: r.z, qty: parseInt(c[r.key], 10) - r.sys, kind: 'conteo',
      count_month: `${month}-01`, note: `Conteo de ${ml(month)}: había ${r.sys}, se contaron ${parseInt(c[r.key], 10)}` })));
    setBusy(false); if (error) return setMsg(error.message); setC({}); setMsg('Conteo aplicado.'); onDone();
  }
  if (!canEdit) return <p className="text-sm text-slate-500">No tienes permiso para hacer el conteo.</p>;
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">Conteo de <b>{ml(month)}</b>: escribe lo que hay físicamente. Solo se registran las diferencias, con su explicación.</p>
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Producto</th><th className="px-3 py-2">Talla</th><th className="px-3 py-2 text-right">Sistema</th><th className="px-3 py-2">Contadas</th><th className="px-3 py-2 text-right">Diferencia</th></tr></thead>
        <tbody>{rows.map(r => { const v = c[r.key]; const d = v === undefined || v === '' ? null : parseInt(v, 10) - r.sys; return <tr key={r.key} className="border-t">
          <td className="px-3 py-1.5">{r.p.name}</td><td className="px-3 py-1.5">{r.z || '—'}</td><td className="px-3 py-1.5 text-right">{r.sys}</td>
          <td className="px-3 py-1.5"><input inputMode="numeric" className="w-20 rounded border px-2 py-1" value={v ?? ''} onChange={e => setC({ ...c, [r.key]: e.target.value.replace(/[^0-9]/g, '') })} /></td>
          <td className={`px-3 py-1.5 text-right font-medium ${d ? (d < 0 ? 'text-red-700' : 'text-green-700') : 'text-slate-400'}`}>{d === null ? '' : d > 0 ? `+${d}` : d}</td></tr>; })}</tbody></table></div>
      <div className="flex items-center gap-2"><button disabled={busy} className={btn} onClick={apply}>Aplicar conteo ({diffs.length} diferencias)</button>{msg && <span className="text-sm text-slate-600">{msg}</span>}</div>
    </div>
  );
}

function Moves({ co, prods }: { co: string; prods: P[] }) {
  const [rows, setRows] = useState<M[]>([]); const [pid, setPid] = useState('');
  useEffect(() => {
    let q = supabase.from('stock_moves').select('*').eq('company_id', co).order('created_at', { ascending: false }).limit(300);
    if (pid) q = q.eq('product_id', pid);
    q.then(r => setRows((r.data as M[]) ?? []));
  }, [co, pid]);
  return (
    <div className="space-y-2">
      <select className={field} value={pid} onChange={e => setPid(e.target.value)}><option value="">Todos los productos</option>{prods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Fecha</th><th className="px-3 py-2">Producto</th><th className="px-3 py-2">Talla</th><th className="px-3 py-2">Tipo</th><th className="px-3 py-2 text-right">Piezas</th><th className="px-3 py-2">Nota</th></tr></thead>
        <tbody>{rows.map(m => <tr key={m.id} className="border-t"><td className="px-3 py-1.5 text-xs">{new Date(m.created_at).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
          <td className="px-3 py-1.5">{prods.find(p => p.id === m.product_id)?.name}</td><td className="px-3 py-1.5">{m.size || '—'}</td><td className="px-3 py-1.5">{KIND[m.kind] ?? m.kind}</td>
          <td className={`px-3 py-1.5 text-right font-medium ${m.qty < 0 ? 'text-red-700' : 'text-green-700'}`}>{m.qty > 0 ? `+${m.qty}` : m.qty}</td>
          <td className="px-3 py-1.5 text-xs text-slate-500">{m.note}{m.author_name ? ` · ${m.author_name}` : ''}</td></tr>)}
          {!rows.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">Sin movimientos.</td></tr>}</tbody></table></div>
    </div>
  );
}

function Setup({ prods, onDone }: { prods: P[]; onDone: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  async function patch(p: P, v: Partial<P>) { const { error } = await supabase.from('products').update(v).eq('id', p.id); if (error) setMsg(error.message); else onDone(); }
  return (
    <div className="space-y-2">
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Producto</th><th className="px-3 py-2">Lleva inventario</th><th className="px-3 py-2">Tallas (separadas por coma)</th><th className="px-3 py-2">Mínimo</th></tr></thead>
        <tbody>{prods.filter(p => p.is_active).map(p => <tr key={p.id} className="border-t">
          <td className="px-3 py-1.5">{p.name}<span className="block text-xs text-slate-400">{p.category}</span></td>
          <td className="px-3 py-1.5"><input type="checkbox" checked={p.track_stock} onChange={e => patch(p, { track_stock: e.target.checked })} /></td>
          <td className="px-3 py-1.5"><input key={p.sizes.join(',')} className="w-full rounded border px-2 py-1" placeholder="Ej. 4, 6, 8, CH, M, G" defaultValue={p.sizes.join(', ')}
            onBlur={e => { const v = e.target.value.split(',').map(x => x.trim().toUpperCase()).filter(Boolean); if (v.join(',') !== p.sizes.join(',')) patch(p, { sizes: [...new Set(v)] }); }} /></td>
          <td className="px-3 py-1.5"><input key={p.min_stock ?? ''} inputMode="numeric" className="w-20 rounded border px-2 py-1" defaultValue={p.min_stock ?? ''}
            onBlur={e => { const v = e.target.value ? parseInt(e.target.value, 10) : null; if (v !== p.min_stock) patch(p, { min_stock: v }); }} /></td></tr>)}</tbody></table></div>
      <p className="text-xs text-slate-500">Con tallas, en Caja se elige la talla al vender. Si cambias las tallas de un producto que ya tiene movimientos, las existencias de las tallas viejas se siguen viendo en Movimientos.</p>
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { refreshUnread } from '../lib/unread';
import { Modal } from './ui';

// Anuncios internos: para todas las sucursales o una. Se marcan leídos al verlos; los que piden "Enterado" se confirman con botón.
const field = 'w-full rounded-xl border border-slate-200 px-3 py-2 text-sm';
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
export interface Ann { id: string; company_id: string | null; title: string; body: string; pinned: boolean; requires_ack: boolean; ends_on: string | null;
  author_name: string | null; created_by: string; created_at: string; cancelled_at: string | null; cancelled_name: string | null; cancel_reason: string | null }
const when = (s: string) => new Date(s).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export default function Announcements() {
  const { user, companies, companyId, can, grants } = useAuth();
  const canPost = can('announcements', 'create'); const canEditAll = can('announcements', 'edit');
  const [list, setList] = useState<Ann[]>([]); const [reads, setReads] = useState<Map<string, { read_at: string; acknowledged_at: string | null }>>(new Map());
  const [msg, setMsg] = useState<string | null>(null); const [form, setForm] = useState(false); const [old, setOld] = useState(false);
  const [readers, setReaders] = useState<Ann | null>(null);
  const load = useCallback(async () => {
    const [a, r] = await Promise.all([
      supabase.from('announcements').select('*').order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(300),
      supabase.from('announcement_reads').select('announcement_id,read_at,acknowledged_at').eq('user_id', user?.id ?? '').limit(2000),
    ]);
    if (a.error) return setMsg(a.error.message);
    setList((a.data as Ann[]) ?? []);
    setReads(new Map(((r.data ?? []) as { announcement_id: string; read_at: string; acknowledged_at: string | null }[]).map(x => [x.announcement_id, x])));
  }, [user?.id]);
  useEffect(() => { load(); }, [load]);
  const t = todayMx();
  const visible = list.filter(a => (companyId === 'all' || !a.company_id || a.company_id === companyId));
  const current = visible.filter(a => !a.cancelled_at && (!a.ends_on || a.ends_on >= t));
  const past = visible.filter(a => a.cancelled_at || (a.ends_on && a.ends_on < t));
  // Marcar como leídos los que se ven en pantalla
  useEffect(() => {
    const unread = current.filter(a => !reads.has(a.id)).map(a => ({ announcement_id: a.id }));
    if (!unread.length) return;
    const timer = window.setTimeout(async () => {
      await supabase.from('announcement_reads').upsert(unread, { onConflict: 'announcement_id,user_id', ignoreDuplicates: true });
      refreshUnread();
    }, 1500);
    return () => clearTimeout(timer);
  }, [current.map(a => a.id).join(','), reads.size]); // eslint-disable-line react-hooks/exhaustive-deps
  async function ack(a: Ann) {
    await supabase.from('announcement_reads').upsert({ announcement_id: a.id }, { onConflict: 'announcement_id,user_id', ignoreDuplicates: true });
    const { error } = await supabase.from('announcement_reads').update({ acknowledged_at: new Date().toISOString() }).eq('announcement_id', a.id).eq('user_id', user!.id);
    if (error) setMsg(error.message); else { load(); refreshUnread(); }
  }
  async function retire(a: Ann) {
    const r = prompt('¿Por qué se retira el anuncio?'); if (!r?.trim()) return;
    const { error } = await supabase.from('announcements').update({ cancelled_at: new Date().toISOString(), cancel_reason: r.trim() }).eq('id', a.id);
    if (error) setMsg(error.message); else load();
  }
  async function pin(a: Ann) { const { error } = await supabase.from('announcements').update({ pinned: !a.pinned }).eq('id', a.id); if (error) setMsg(error.message); else load(); }
  const manage = (a: Ann) => a.created_by === user?.id || canEditAll;
  const coName = (id: string | null) => id ? companies.find(c => c.id === id)?.trade_name ?? '' : 'Todas las sucursales';
  const card = (a: Ann) => { const r = reads.get(a.id); const isNew = !r; const dead = !!a.cancelled_at || (!!a.ends_on && a.ends_on < t); return (
    <article key={a.id} className={`space-y-2 rounded-2xl bg-white p-4 shadow-sm ${a.pinned && !dead ? 'ring-2 ring-brand/40' : ''} ${dead ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-start gap-2">
        <h3 className="flex-1 text-base font-semibold">{a.pinned && !dead && '📌 '}{a.title}{isNew && !dead && <span className="ml-2 rounded-full bg-brand px-2 py-0.5 align-middle text-[10px] font-semibold text-white">NUEVO</span>}</h3>
        <span className="text-xs text-slate-500">{coName(a.company_id)}</span>
      </div>
      {a.body && <p className="whitespace-pre-wrap text-sm text-slate-700">{a.body}</p>}
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <span>{a.author_name} · {when(a.created_at)}{a.ends_on ? ` · hasta ${a.ends_on}` : ''}</span>
        {a.cancelled_at && <span className="text-red-700">Retirado por {a.cancelled_name}: {a.cancel_reason}</span>}
        <span className="ml-auto flex flex-wrap gap-2">
          {a.requires_ack && !dead && (r?.acknowledged_at ? <span className="text-green-700">✓ Enterado</span>
            : <button className="rounded-lg bg-brand px-3 py-1 text-white" onClick={() => ack(a)}>Enterado</button>)}
          {manage(a) && <button className="underline" onClick={() => setReaders(a)}>Quién lo leyó</button>}
          {manage(a) && !a.cancelled_at && <button className="underline" onClick={() => pin(a)}>{a.pinned ? 'Desfijar' : 'Fijar'}</button>}
          {manage(a) && !a.cancelled_at && <button className="text-red-600 underline" onClick={() => retire(a)}>Retirar</button>}
        </span>
      </div>
    </article>); };
  const postCompanies = companies.filter(c => c.is_active && (user?.role === 'director' || grants.some(g => g.module === 'announcements' && g.action === 'create' && (g.company_id === null || g.company_id === c.id))));
  const canPostAll = user?.role === 'director' || grants.some(g => g.module === 'announcements' && g.action === 'create' && g.company_id === null);
  return (
    <div className="mx-auto max-w-3xl space-y-3">
      {canPost && <button className="rounded-xl bg-brand px-4 py-2 text-sm text-white" onClick={() => setForm(true)}>+ Nuevo anuncio</button>}
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {current.map(card)}
      {!current.length && <p className="rounded-2xl border border-dashed bg-white p-6 text-center text-sm text-slate-500">No hay anuncios vigentes.</p>}
      {past.length > 0 && <button className="text-sm text-slate-500 underline" onClick={() => setOld(!old)}>{old ? 'Ocultar' : 'Ver'} anuncios pasados ({past.length})</button>}
      {old && past.map(card)}
      {form && <NewAnn companies={postCompanies} canAll={canPostAll} def={companyId !== 'all' ? companyId : canPostAll ? '' : postCompanies[0]?.id ?? ''} onClose={() => setForm(false)} onDone={() => { setForm(false); load(); }} />}
      {readers && <Readers a={readers} onClose={() => setReaders(null)} />}
    </div>
  );
}

function NewAnn({ companies, canAll, def, onClose, onDone }: { companies: { id: string; trade_name: string }[]; canAll: boolean; def: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: '', body: '', company: def, pinned: false, ack: false, ends: '' }); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const { user } = useAuth();
  async function save() {
    if (!f.title.trim()) return setMsg('Ponle título.');
    setBusy(true);
    const { error } = await supabase.from('announcements').insert({ title: f.title.trim(), body: f.body.trim(), company_id: f.company || null, pinned: f.pinned, requires_ack: f.ack, ends_on: f.ends || null, created_by: user!.id });
    setBusy(false); if (error) setMsg(error.message); else onDone();
  }
  return (
    <Modal title="Nuevo anuncio" onClose={onClose}>
      <input className={field} placeholder="Título" value={f.title} onChange={e => setF({ ...f, title: e.target.value })} autoFocus />
      <textarea className={`${field} min-h-[8rem]`} placeholder="Mensaje" value={f.body} onChange={e => setF({ ...f, body: e.target.value })} />
      <label className="block text-sm">Para
        <select className={field} value={f.company} onChange={e => setF({ ...f, company: e.target.value })}>
          {canAll && <option value="">Todas las sucursales</option>}
          {companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}</select></label>
      <label className="block text-sm">Se muestra hasta (opcional)<input type="date" className={field} value={f.ends} onChange={e => setF({ ...f, ends: e.target.value })} /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.pinned} onChange={e => setF({ ...f, pinned: e.target.checked })} /> Fijarlo arriba</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ack} onChange={e => setF({ ...f, ack: e.target.checked })} /> Pedir "Enterado" (para saber quién lo confirmó)</label>
      <p className="text-xs text-slate-500">Un anuncio publicado no se edita: si te equivocas, retíralo y publica otro.</p>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <button className="rounded-xl bg-brand px-4 py-2 text-sm text-white disabled:opacity-50" disabled={busy} onClick={save}>Publicar</button>
    </Modal>
  );
}

function Readers({ a, onClose }: { a: Ann; onClose: () => void }) {
  const [rows, setRows] = useState<{ user_id: string; name: string; read_at: string; acknowledged_at: string | null }[] | null>(null); const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { supabase.rpc('announcement_readers', { p_id: a.id }).then(r => { if (r.error) setMsg(r.error.message); else setRows(r.data as typeof rows); }); }, [a.id]);
  return (
    <Modal title={`Quién leyó: ${a.title}`} onClose={onClose}>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {rows && !rows.length && <p className="text-sm text-slate-500">Nadie lo ha abierto todavía.</p>}
      {rows && rows.length > 0 && <table className="w-full text-sm"><tbody>{rows.map(r => <tr key={r.user_id} className="border-t">
        <td className="px-2 py-1">{r.name}</td><td className="px-2 py-1 text-xs text-slate-500">leído {when(r.read_at)}</td>
        {a.requires_ack && <td className="px-2 py-1 text-xs">{r.acknowledged_at ? <span className="text-green-700">✓ Enterado</span> : <span className="text-amber-700">sin confirmar</span>}</td>}</tr>)}</tbody></table>}
    </Modal>
  );
}

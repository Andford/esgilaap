import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { refreshUnread } from '../lib/unread';
import { Avatar } from './ProfilePanel';
import { Modal } from './ui';

// Chats internos entre usuarios de la app: 1 a 1 y grupos. Llegan en tiempo real (y se revisan cada 10 s por si acaso).
// Los mensajes no se editan ni se borran.
interface Member { id: string; name: string; avatar_path: string | null }
interface Thread { thread_id: string; title: string | null; is_group: boolean; last_message_at: string; last_body: string | null; last_sender: string | null; unread: number; members: Member[] | null }
interface Msg { id: string; thread_id: string; sender_id: string; sender_name: string | null; body: string; created_at: string }
interface Person { id: string; name: string; avatar_path: string | null; role: string }

const field = 'w-full rounded-xl border border-slate-200 px-3 py-2 text-sm';
const nameOf = (t: Thread) => t.is_group ? t.title ?? 'Grupo' : t.members?.[0]?.name ?? 'Chat';
const short = (s: string) => {
  const d = new Date(s); const today = new Date();
  return d.toDateString() === today.toDateString() ? d.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
};

export default function Chats() {
  const { user } = useAuth();
  const [threads, setThreads] = useState<Thread[]>([]); const [sel, setSel] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]); const [text, setText] = useState(''); const [err, setErr] = useState<string | null>(null);
  const [newChat, setNewChat] = useState<'direct' | 'group' | 'add' | null>(null); const [q, setQ] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const loadThreads = useCallback(async () => {
    const r = await supabase.rpc('chat_inbox'); if (r.error) return setErr(r.error.message);
    setThreads((r.data as Thread[]) ?? []);
  }, []);
  const loadMsgs = useCallback(async (t: string) => {
    const r = await supabase.from('chat_messages').select('*').eq('thread_id', t).order('created_at', { ascending: false }).limit(300);
    if (r.error) return setErr(r.error.message);
    setMsgs(((r.data as Msg[]) ?? []).reverse());
    await supabase.from('chat_members').update({ last_read_at: new Date().toISOString() }).eq('thread_id', t).eq('user_id', user!.id);
    refreshUnread();
  }, [user]);
  useEffect(() => { loadThreads(); }, [loadThreads]);
  useEffect(() => { if (sel) loadMsgs(sel); else setMsgs([]); }, [sel, loadMsgs]);
  // Tiempo real + revisión cada 10 s
  const selRef = useRef(sel); selRef.current = sel;
  useEffect(() => {
    const ch = supabase.channel(`chats-${Math.random().toString(36).slice(2)}`).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, p => {
      const m = p.new as Msg;
      if (m.thread_id === selRef.current) setMsgs(x => x.some(y => y.id === m.id) ? x : [...x, m]);
      loadThreads();
      if (m.thread_id === selRef.current) supabase.from('chat_members').update({ last_read_at: new Date().toISOString() }).eq('thread_id', m.thread_id).eq('user_id', user!.id).then(refreshUnread);
    }).subscribe();
    const t = window.setInterval(() => { loadThreads(); if (selRef.current) loadMsgs(selRef.current); }, 10000);
    return () => { supabase.removeChannel(ch); clearInterval(t); };
  }, [loadThreads, loadMsgs, user]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [msgs.length, sel]);

  async function send() {
    const body = text.trim(); if (!body || !sel) return;
    setText('');
    const { data, error } = await supabase.from('chat_messages').insert({ thread_id: sel, body, sender_id: user!.id }).select().single();
    if (error) { setErr(error.message); setText(body); return; }
    setMsgs(x => x.some(y => y.id === (data as Msg).id) ? x : [...x, data as Msg]); loadThreads();
  }
  const cur = threads.find(t => t.thread_id === sel);
  const shown = threads.filter(t => !q || nameOf(t).toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="flex flex-nowrap h-[calc(100dvh-11rem)] min-h-[420px] overflow-hidden rounded-2xl bg-white shadow-sm md:h-[calc(100vh-10rem)]">
      {/* Lista de chats (en celular se oculta al abrir uno) */}
      <div className={`flex w-full flex-col border-r border-slate-100 md:w-80 md:shrink-0 ${sel ? 'hidden md:flex' : 'flex'}`}>
        <div className="space-y-2 border-b border-slate-100 p-3">
          <div className="flex gap-2">
            <button className="flex-1 rounded-xl bg-brand px-3 py-2 text-sm text-white" onClick={() => setNewChat('direct')}>+ Chat</button>
            <button className="flex-1 rounded-xl border px-3 py-2 text-sm" onClick={() => setNewChat('group')}>+ Grupo</button>
          </div>
          <input className={field} placeholder="Buscar chat" value={q} onChange={e => setQ(e.target.value)} />
        </div>
        <div className="flex-1 overflow-y-auto">
          {shown.map(t => <button key={t.thread_id} onClick={() => setSel(t.thread_id)}
            className={`flex w-full flex-nowrap items-center gap-3 border-b border-slate-50 px-3 py-2.5 text-left hover:bg-slate-50 ${sel === t.thread_id ? 'bg-brand/5' : ''}`}>
            {t.is_group ? <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand/10 text-sm font-semibold text-brand">{(t.title ?? 'G').slice(0, 2).toUpperCase()}</span>
              : <Avatar path={t.members?.[0]?.avatar_path} name={nameOf(t)} size={40} />}
            <span className="min-w-0 flex-1">
              <span className="flex flex-nowrap items-center gap-2"><span className={`flex-1 truncate text-sm ${t.unread ? 'font-semibold' : 'font-medium'}`}>{nameOf(t)}</span>
                <span className="shrink-0 text-[11px] text-slate-400">{t.last_body ? short(t.last_message_at) : ''}</span></span>
              <span className="flex flex-nowrap items-center gap-2"><span className="flex-1 truncate text-xs text-slate-500">{t.last_body ? `${t.is_group && t.last_sender ? `${t.last_sender.split(' ')[0]}: ` : ''}${t.last_body}` : 'Sin mensajes'}</span>
                {t.unread > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-white">{t.unread}</span>}</span>
            </span>
          </button>)}
          {!shown.length && <p className="p-6 text-center text-sm text-slate-400">{threads.length ? 'Sin resultados.' : 'Todavía no tienes chats. Empieza uno con "+ Chat".'}</p>}
        </div>
      </div>

      {/* Conversación */}
      <div className={`min-w-0 flex-1 flex-col ${sel ? 'flex' : 'hidden md:flex'}`}>
        {!cur ? <div className="grid flex-1 place-items-center text-sm text-slate-400">Elige un chat</div> : <>
          <div className="flex flex-nowrap items-center gap-3 border-b border-slate-100 px-3 py-2">
            <button className="rounded-lg px-2 py-1 text-lg md:hidden" onClick={() => setSel(null)} aria-label="Regresar">←</button>
            {cur.is_group ? <span className="grid h-9 w-9 place-items-center rounded-full bg-brand/10 text-xs font-semibold text-brand">{(cur.title ?? 'G').slice(0, 2).toUpperCase()}</span>
              : <Avatar path={cur.members?.[0]?.avatar_path} name={nameOf(cur)} size={36} />}
            <div className="min-w-0 flex-1"><p className="truncate font-medium">{nameOf(cur)}</p>
              {cur.is_group && <p className="truncate text-xs text-slate-500">{(cur.members ?? []).map(m => m.name.split(' ')[0]).join(', ')} y tú</p>}</div>
            {cur.is_group && <button className="rounded-lg border px-2 py-1 text-xs" onClick={() => setNewChat('add')}>+ Agregar</button>}
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto bg-slate-50 p-3">
            {msgs.map((m, i) => { const mine = m.sender_id === user?.id; const prev = msgs[i - 1];
              const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
              return <div key={m.id}>
                {newDay && <p className="py-2 text-center text-[11px] text-slate-400">{new Date(m.created_at).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' })}</p>}
                <div className={`flex flex-nowrap ${mine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[80%] rounded-2xl px-3 py-1.5 text-sm shadow-sm ${mine ? 'rounded-br-sm bg-brand text-white' : 'rounded-bl-sm bg-white'}`}>
                    {cur.is_group && !mine && (prev?.sender_id !== m.sender_id || newDay) && <p className="text-[11px] font-semibold text-brand">{m.sender_name}</p>}
                    <p className="whitespace-pre-wrap break-words">{m.body}</p>
                    <p className={`text-right text-[10px] ${mine ? 'text-white/70' : 'text-slate-400'}`}>{new Date(m.created_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}</p>
                  </div></div></div>; })}
            {!msgs.length && <p className="py-8 text-center text-sm text-slate-400">Escribe el primer mensaje.</p>}
            <div ref={endRef} />
          </div>
          <form className="flex flex-nowrap items-end gap-2 border-t border-slate-100 p-2" onSubmit={e => { e.preventDefault(); send(); }}>
            <textarea rows={1} className={`${field} max-h-32 resize-none`} placeholder="Escribe un mensaje" value={text} onChange={e => setText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(min-width: 768px)').matches) { e.preventDefault(); send(); } }} />
            <button className="rounded-xl bg-brand px-4 py-2 text-sm text-white disabled:opacity-50" disabled={!text.trim()}>Enviar</button>
          </form>
        </>}
        {err && <p className="m-2 rounded bg-red-50 p-2 text-sm text-red-700">{err}</p>}
      </div>

      {newChat && <PeoplePicker mode={newChat} exclude={newChat === 'add' ? (cur?.members ?? []).map(m => m.id) : []} onClose={() => setNewChat(null)}
        onPick={async (ids, title) => {
          const r = newChat === 'direct' ? await supabase.rpc('chat_open_direct', { p_user: ids[0] })
            : await supabase.rpc('chat_group', { p_title: title ?? '', p_users: ids, p_thread: newChat === 'add' ? sel : null });
          if (r.error) return r.error.message;
          setNewChat(null); await loadThreads(); setSel(r.data as string); return null;
        }} />}
    </div>
  );
}

function PeoplePicker({ mode, exclude, onClose, onPick }: { mode: 'direct' | 'group' | 'add'; exclude: string[]; onClose: () => void; onPick: (ids: string[], title?: string) => Promise<string | null> }) {
  const [people, setPeople] = useState<Person[]>([]); const [q, setQ] = useState(''); const [sel, setSel] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState(''); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { supabase.rpc('chat_directory').then(r => { if (r.error) setMsg(r.error.message); else setPeople((r.data as Person[]) ?? []); }); }, []);
  const list = useMemo(() => people.filter(p => !exclude.includes(p.id) && (!q || p.name.toLowerCase().includes(q.toLowerCase()))), [people, q, exclude]);
  async function go(ids: string[]) { setBusy(true); const e = await onPick(ids, title.trim()); setBusy(false); if (e) setMsg(e); }
  return (
    <Modal title={mode === 'direct' ? 'Nuevo chat' : mode === 'group' ? 'Nuevo grupo' : 'Agregar al grupo'} onClose={onClose}>
      {mode === 'group' && <input className={field} placeholder="Nombre del grupo (ej. Coaches Viñedos)" value={title} onChange={e => setTitle(e.target.value)} />}
      <input className={field} placeholder="Buscar persona" value={q} onChange={e => setQ(e.target.value)} autoFocus={mode !== 'group'} />
      <div className="max-h-80 space-y-0.5 overflow-y-auto">
        {list.map(p => <label key={p.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-slate-50"
          onClick={mode === 'direct' ? () => !busy && go([p.id]) : undefined}>
          {mode !== 'direct' && <input type="checkbox" checked={sel.has(p.id)} onChange={() => setSel(s => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })} />}
          <Avatar path={p.avatar_path} name={p.name} size={32} /><span className="flex-1 text-sm">{p.name}</span><span className="text-[11px] capitalize text-slate-400">{p.role}</span>
        </label>)}
        {!list.length && <p className="p-4 text-center text-sm text-slate-400">{people.length ? 'Sin resultados.' : 'No hay otros usuarios activos.'}</p>}
      </div>
      <p className="text-xs text-slate-500">Solo aparecen las personas que tienen usuario activo en la app.</p>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {mode !== 'direct' && <button className="rounded-xl bg-brand px-4 py-2 text-sm text-white disabled:opacity-50" disabled={busy || !sel.size || (mode === 'group' && !title.trim())} onClick={() => go([...sel])}>
        {mode === 'group' ? `Crear grupo (${sel.size})` : `Agregar (${sel.size})`}</button>}
    </Modal>
  );
}

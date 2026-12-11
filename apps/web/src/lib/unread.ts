import { useCallback, useEffect, useState } from 'react';
import { supabase } from './supabase';
import { usePrefs } from './prefs';
import { useAuth } from './auth';

// Contadores rojos: chats sin leer, anuncios nuevos y movimientos del calendario desde la última vez que lo abriste.
// Se refrescan cada 30 s, en tiempo real y cuando alguna pantalla llama refreshUnread().
export const refreshUnread = () => window.dispatchEvent(new Event('esgila:unread'));

export function useUnread(enabled = true) {
  const { prefs, set } = usePrefs(); const { user } = useAuth();
  const [chats, setChats] = useState(0); const [anuncios, setAnuncios] = useState(0); const [calendario, setCal] = useState(0);
  const seenCal = prefs.seen?.calendario;
  useEffect(() => { if (enabled && user && !seenCal) set({ seen: { ...(prefs.seen ?? {}), calendario: new Date().toISOString() } }); }, [enabled, user, seenCal]); // eslint-disable-line react-hooks/exhaustive-deps
  const load = useCallback(async () => {
    if (!enabled || !user) return;
    const since = seenCal ?? new Date().toISOString();
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const [c, a, r, ev] = await Promise.all([
      supabase.rpc('chat_inbox'),
      supabase.from('announcements').select('id,ends_on').is('cancelled_at', null).order('created_at', { ascending: false }).limit(100),
      supabase.from('announcement_reads').select('announcement_id').eq('user_id', user.id).limit(1000),
      supabase.from('calendar_events').select('id', { count: 'exact', head: true }).neq('created_by', user.id).gte('date', addDays(today, -1))
        .or(`created_at.gt."${since}",cancelled_at.gt."${since}"`),
    ]);
    setChats(((c.data ?? []) as { unread: number }[]).reduce((s, x) => s + (x.unread || 0), 0));
    const read = new Set(((r.data ?? []) as { announcement_id: string }[]).map(x => x.announcement_id));
    setAnuncios(((a.data ?? []) as { id: string; ends_on: string | null }[]).filter(x => (!x.ends_on || x.ends_on >= today) && !read.has(x.id)).length);
    setCal(ev.count ?? 0);
  }, [enabled, user, seenCal]);
  useEffect(() => {
    load(); const t = window.setInterval(load, 30000);
    const h = () => load(); window.addEventListener('esgila:unread', h);
    const ch = supabase.channel(`unread-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, h)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'announcements' }, h).subscribe();
    return () => { clearInterval(t); window.removeEventListener('esgila:unread', h); supabase.removeChannel(ch); };
  }, [load]);
  const markSeen = useCallback((k: string) => set({ seen: { ...(prefs.seen ?? {}), [k]: new Date().toISOString() } }), [prefs.seen, set]);
  return { chats, anuncios, calendario, markSeen };
}
const addDays = (s: string, n: number) => new Date(new Date(`${s}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);

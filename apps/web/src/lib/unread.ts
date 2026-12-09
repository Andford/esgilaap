import { useCallback, useEffect, useState } from 'react';
import { supabase } from './supabase';

// Contadores de chats sin leer y anuncios nuevos para el menú e Inicio. Se refrescan solos cada 30 s
// y al instante cuando alguna pantalla avisa con refreshUnread().
export const refreshUnread = () => window.dispatchEvent(new Event('esgila:unread'));

export function useUnread(enabled = true) {
  const [chats, setChats] = useState(0); const [anuncios, setAnuncios] = useState(0);
  const load = useCallback(async () => {
    if (!enabled) return;
    const [c, a, r] = await Promise.all([
      supabase.rpc('chat_inbox'),
      supabase.from('announcements').select('id,ends_on').is('cancelled_at', null).order('created_at', { ascending: false }).limit(100),
      supabase.from('announcement_reads').select('announcement_id').limit(1000),
    ]);
    setChats(((c.data ?? []) as { unread: number }[]).reduce((s, x) => s + (x.unread || 0), 0));
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const read = new Set(((r.data ?? []) as { announcement_id: string }[]).map(x => x.announcement_id));
    setAnuncios(((a.data ?? []) as { id: string; ends_on: string | null }[]).filter(x => (!x.ends_on || x.ends_on >= today) && !read.has(x.id)).length);
  }, [enabled]);
  useEffect(() => {
    load(); const t = window.setInterval(load, 30000);
    const h = () => load(); window.addEventListener('esgila:unread', h);
    const ch = supabase.channel(`unread-${Math.random().toString(36).slice(2)}`).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, h)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'announcements' }, h).subscribe();
    return () => { clearInterval(t); window.removeEventListener('esgila:unread', h); supabase.removeChannel(ch); };
  }, [load]);
  return { chats, anuncios };
}

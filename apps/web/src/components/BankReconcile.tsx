import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { parseStatement, pdfToRows, statementDepositTotal, tidyBankRow, type Parsed, type PdfItem } from '../lib/bankParse';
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
type Row = Parsed & { co: string; kind: string; terminal_id: string | null; hint?: string; file: number };
interface PFile { name: string; account: string; total: number | null; ocr: boolean; count: number; sum: number }
interface TermAll extends Term { company_id: string }
const normT = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// PDF: pdf.js (y el OCR, si el PDF no trae texto) se cargan del CDN solo cuando se sube un PDF
// (window.__ESGILA_OCR permite apuntar a copias locales en pruebas)
const LOCAL = (window as unknown as { __ESGILA_OCR?: { pdfjs: string; tess: string; opts: Record<string, unknown> } }).__ESGILA_OCR;
const PDFJS = LOCAL?.pdfjs ?? 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build';
const TESS = LOCAL?.tess ?? 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js';
type PdfPage = { getTextContent: () => Promise<{ items: { str?: string; transform: number[]; width: number }[] }>;
  getViewport: (o: { scale: number }) => { width: number; height: number }; render: (o: { canvasContext: CanvasRenderingContext2D; viewport: unknown }) => { promise: Promise<void> } };
async function readPdf(buf: ArrayBuffer, progress: (m: string) => void): Promise<{ rows: unknown[][]; total: number | null; ocr: boolean }> {
  type PdfJs = { GlobalWorkerOptions: { workerSrc: string }; getDocument: (o: { data: Uint8Array }) => { promise: Promise<{ numPages: number; getPage: (n: number) => Promise<PdfPage> }> } };
  const pdfjs = await import(/* @vite-ignore */ `${PDFJS}/pdf.min.mjs`) as PdfJs;
  pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}/pdf.worker.min.mjs`;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise; let pages: PdfItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    pages.push(tc.items.filter(it => typeof it.str === 'string' && it.str.trim()).map(it => ({ str: it.str!, x: it.transform[4], y: it.transform[5], w: it.width })));
  }
  if (pages.flat().length > 30) return { rows: pdfToRows(pages), total: statementDepositTotal(pages), ocr: false };
  // Sin texto (los estados de Santander vienen como imagen): se lee con OCR, página por página
  type Tess = { createWorker: (lang: string, oem?: number, opts?: Record<string, unknown>) => Promise<{ setParameters: (p: Record<string, string>) => Promise<unknown>; recognize: (c: HTMLCanvasElement) => Promise<{ data: { words: { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[] } }>; terminate: () => Promise<unknown> }> };
  progress('Preparando la lectura del PDF (OCR)…');
  const T = (await import(/* @vite-ignore */ TESS)) as { default?: Tess; createWorker?: Tess['createWorker'] }; const tess: Tess = T.createWorker ? (T as Tess) : T.default!;
  const worker = await tess.createWorker('spa', 1, LOCAL?.opts); await worker.setParameters({ tessedit_pageseg_mode: '6' });
  pages = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      progress(`Leyendo página ${i} de ${doc.numPages}…`);
      const page = await doc.getPage(i); const vp = page.getViewport({ scale: 200 / 72 });
      const canvas = document.createElement('canvas'); canvas.width = vp.width; canvas.height = vp.height;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const { data } = await worker.recognize(canvas);
      pages.push(data.words.filter(w => w.text.trim()).map(w => ({ str: w.text, x: w.bbox.x0, y: -(w.bbox.y0 + w.bbox.y1) / 2, w: w.bbox.x1 - w.bbox.x0 })));
    }
  } finally { await worker.terminate(); }
  return { rows: pdfToRows(pages, 9), total: statementDepositTotal(pages, 9), ocr: true };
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
  const { can, companies } = useAuth(); const canEdit = can('cashbox', 'configure');
  const [month, setMonth] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }).slice(0, 7));
  const [movs, setMovs] = useState<Mov[]>([]); const [pays, setPays] = useState<Pay[]>([]); const [links, setLinks] = useState<{ movement_id: string; sale_payment_id: string }[]>([]);
  const [terms, setTerms] = useState<Term[]>([]); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<'pendiente' | 'conciliado' | 'ignorado' | 'todos'>('pendiente'); const [pick, setPick] = useState<Mov | null>(null);
  const [preview, setPreview] = useState<{ files: PFile[]; rows: Row[]; dup: number } | null>(null); const [prog, setProg] = useState<string | null>(null);
  const [account] = useState(() => { try { return localStorage.getItem('conc.cuenta') ?? ''; } catch { return ''; } });
  const from = `${month}-01`, to = addDays(iso(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0, 12))), 0);

  const load = useCallback(async () => {
    setMsg(null);
    const [rm, rp, rt] = await Promise.all([
      supabase.from('bank_movements').select('id,moved_on,description,reference,amount_cents,kind,terminal_id,status,note,matched_name').eq('company_id', co).gte('moved_on', from).lte('moved_on', to).order('moved_on').limit(3000),
      supabase.from('sale_payments').select('id,amount_cents,paid_on,reference,payment_methods!inner(kind,name),sales!inner(company_id,folio,customer_name,student_id,cancelled_at,students(full_name))')
        .eq('sales.company_id', co).is('sales.cancelled_at', null).in('payment_methods.kind', ['transferencia', 'tarjeta']).gte('paid_on', addDays(from, -6)).lte('paid_on', to).limit(5000),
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

  const accountFromName = (n: string) => n.replace(/\.[a-z]+$/i, '').replace(/^[0-9a-f]{8}-/i, '').replace(/ESTADO_DE_CUENTA-?/i, '')
    .replace(/[-_]?(ENERO|FEBRERO|MARZO|ABRIL|MAYO|JUNIO|JULIO|AGOSTO|SEPTIEMBRE|OCTUBRE|NOVIEMBRE|DICIEMBRE).*$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 60);
  async function readOne(f: File, i: number, n: number) {
    const buf = await f.arrayBuffer(); let parsed: Parsed[] = []; let total: number | null = null; let ocr = false;
    const tag = n > 1 ? `Archivo ${i + 1} de ${n} (${f.name}): ` : '';
    if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') { const r = await readPdf(buf, m => setProg(tag + m)); parsed = parseStatement(r.rows); total = r.total; ocr = r.ocr; }
    else {
      const wb = XLSX.read(buf, { cellDates: false }); const errs: string[] = [];
      for (const sn of wb.SheetNames) { try { parsed.push(...parseStatement(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sn], { header: 1, raw: true, defval: null }))); } catch (e) { errs.push((e as Error).message); } }
      if (!parsed.length && errs.length) throw new Error(`${f.name}: ${errs[0]}`);
    }
    if (!parsed.length) throw new Error(`${f.name}: no tiene depósitos.`);
    return { parsed: parsed.map(tidyBankRow), total, ocr };
  }
  /** Varios archivos a la vez (varias cuentas, o un mes en dos partes). Lo repetido entre archivos o con lo ya importado no se duplica. */
  async function readFiles(list: File[]) {
    setMsg(null); setBusy(true);
    try {
      const tr = await supabase.from('card_terminals').select('id,name,affiliation,company_id').eq('is_active', true);
      const allTerms = (tr.data ?? []) as TermAll[];
      const keys = companies.map(c => ({ id: c.id, k: normT(c.trade_name).replace(/^esgila\s*/, '').trim() })).filter(x => x.k);
      const files: PFile[] = []; let rows: Row[] = []; const seen = new Set<string>(); let dup = 0;
      for (let i = 0; i < list.length; i++) {
        const f = list[i]; const { parsed, total, ocr } = await readOne(f, i, list.length);
        // mismo nombre de cuenta para las partes de una misma cuenta (ej. "PYME parte 1" y "PYME parte 2")
        const acc = list.length === 1 && account.trim() ? account.trim() : accountFromName(f.name).replace(/\s*(parte|part|pt)\s*\d+$/i, '');
        files.push({ name: f.name, account: acc, total, ocr, count: parsed.length, sum: parsed.reduce((a, r) => a + r.amount_cents, 0) });
        for (const p of parsed) {
          const tg = normT(p.tag); const hay = `${p.description} ${p.reference}`;
          const term = allTerms.find(t => t.affiliation && hay.includes(t.affiliation.replace(/^0+/, '')));
          const byTag = keys.find(x => new RegExp(`\\b${x.k}\\b`).test(tg));
          const coOf = /no del gym|no es del|personal|ajeno/.test(tg) ? 'ignorar' : byTag?.id ?? term?.company_id ?? co;
          const g = guessKind(p.description, allTerms);
          const kind = /tarjeta/.test(tg) || term ? 'tarjeta' : /transfer/.test(tg) ? 'transferencia' : g.kind;
          const r: Row = { ...p, reference: p.time ? `${p.reference}${p.reference ? ' · ' : ''}${p.time}` : p.reference, co: coOf, kind, terminal_id: term?.id ?? g.terminal_id, file: i };
          const key = `${r.moved_on}|${r.amount_cents}|${r.description}|${r.reference}`;   // partes que se enciman: el mismo renglón en dos archivos
          if (seen.has(key)) { dup++; continue; } seen.add(key); rows.push(r);
        }
      }
      rows = rows.sort((a, b) => a.moved_on.localeCompare(b.moved_on) || a.time.localeCompare(b.time));
      // Transferencias sin clasificación: si hay un cobro en Caja con el mismo monto y fecha cercana en una sola sucursal, va a esa
      const loose = rows.filter(r => r.kind === 'transferencia' && !r.tag && r.co === co);
      if (loose.length && companies.length > 1) {
        const lo = addDays(rows[0].moved_on, -6), hi2 = addDays(rows[rows.length - 1].moved_on, 2);
        const pr = await supabase.from('sale_payments').select('amount_cents,paid_on,payment_methods!inner(kind),sales!inner(company_id,cancelled_at)')
          .eq('payment_methods.kind', 'transferencia').is('sales.cancelled_at', null).gte('paid_on', lo).lte('paid_on', hi2).limit(10000);
        const pays = ((pr.data ?? []) as unknown as { amount_cents: number; paid_on: string; sales: { company_id: string } }[]);
        for (const r of loose) {
          const cos = new Set(pays.filter(p => Number(p.amount_cents) === r.amount_cents && diffDays(r.moved_on, p.paid_on) >= -2 && diffDays(r.moved_on, p.paid_on) <= 4).map(p => p.sales.company_id));
          if (cos.size === 1) { r.co = [...cos][0]; r.hint = 'por cobro en Caja'; }
        }
      }
      setPreview({ files, rows, dup });
    } catch (e) { setMsg((e as Error).message); }
    setBusy(false); setProg(null);
  }
  async function importIt() {
    if (!preview) return;
    if (preview.files.some(f => !f.account.trim())) return setMsg('Escribe a qué cuenta pertenece cada archivo (ej. Santander PYME).');
    setBusy(true); setMsg(null);
    if (preview.files.length === 1) try { localStorage.setItem('conc.cuenta', preview.files[0].account.trim()); } catch { /* sin almacenamiento */ }
    const groups = new Map<string, Row[]>();
    for (const r of preview.rows) { const k = `${r.co === 'ignorar' ? co : r.co}|${r.file}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
    for (const [k, rs] of groups) {
      const [c, fi] = k.split('|'); const pf = preview.files[+fi];
      const st = await supabase.from('bank_statements').insert({ company_id: c, account_name: pf.account.trim(), file_name: pf.name }).select('id').single();
      if (st.error) { setBusy(false); return setMsg(`${companies.find(x => x.id === c)?.trade_name}: ${st.error.message}`); }
      const rows = rs.map(r => ({ company_id: c, statement_id: st.data.id, moved_on: r.moved_on, description: r.description, reference: r.reference, amount_cents: r.amount_cents,
        kind: r.kind, terminal_id: r.terminal_id && r.co !== 'ignorar' ? r.terminal_id : null,
        status: r.co === 'ignorar' ? 'ignorado' : 'pendiente', note: r.co === 'ignorar' ? `No es del gym${r.tag ? ` (archivo: ${r.tag})` : ''}` : r.tag ? `Archivo: ${r.tag}` : null }));
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await supabase.from('bank_movements').upsert(rows.slice(i, i + 500), { onConflict: 'company_id,moved_on,amount_cents,description,reference', ignoreDuplicates: true });
        if (error) { setBusy(false); return setMsg(error.message); }
      }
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
          <label className="cursor-pointer rounded-lg border px-3 py-1.5 text-sm">📄 Subir estados de cuenta (PDF, Excel o CSV · uno o varios)<input type="file" multiple accept=".csv,.xls,.xlsx,.pdf,application/pdf" className="hidden" onChange={e => { const fs = [...(e.target.files ?? [])]; if (fs.length) readFiles(fs); e.target.value = ''; }} /></label>
          {exactCount > 0 && <button className={btn} disabled={busy} onClick={acceptAll}>✓ Conciliar {exactCount} sugerencias</button>}</>}
      </div>
      {prog && <p className="rounded-lg bg-sky-50 p-2 text-sm text-sky-800">⏳ {prog} (los estados de Santander vienen como imagen; leer cada página tarda unos segundos)</p>}
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {preview && <div className="space-y-2 rounded-xl border border-brand/30 bg-white p-3 text-sm">
        <p>{preview.rows.length} depósitos por {money(preview.rows.reduce((a, r) => a + r.amount_cents, 0))} ({preview.rows[0].moved_on} a {preview.rows[preview.rows.length - 1].moved_on}).
          {preview.dup > 0 && ` ${preview.dup} renglones venían repetidos entre archivos y se tomaron una sola vez.`} Lo que ya se había importado antes no se duplica.</p>
        <div className="space-y-1">{preview.files.map((f, i) => { const ok = f.total === null ? null : Math.abs(f.sum - f.total) < 1; return (
          <div key={i} className={`flex flex-wrap items-center gap-2 rounded-lg p-2 text-sm ${ok === false ? 'bg-amber-50 text-amber-800' : ok ? 'bg-green-50 text-green-800' : 'bg-slate-50'}`}>
            <span className="min-w-0 flex-1 truncate"><b>{f.name}</b> · {f.count} depósitos · {money(f.sum)}
              {f.total !== null && (ok ? ' · ✓ cuadra con el total del estado' : ` · ⚠ el estado dice ${money(f.total)}${f.ocr ? ' (leído con OCR: revisa antes de importar)' : ''}`)}</span>
            <label className="flex items-center gap-1 text-xs">Cuenta<input className="rounded border px-2 py-1 text-sm" value={f.account}
              onChange={e => setPreview(pv => pv && ({ ...pv, files: pv.files.map((x, j) => j === i ? { ...x, account: e.target.value } : x) }))} /></label>
          </div>); })}</div>
        <p className="flex flex-wrap gap-2">{[...companies.map(c => [c.id, c.trade_name]), ['ignorar', 'No es del gym']].map(([id, name]) => { const rs = preview.rows.filter(r => r.co === id); return rs.length
          ? <span key={id} className={`rounded-full px-3 py-1 text-xs ${id === 'ignorar' ? 'bg-slate-100 text-slate-600' : 'bg-brand/10 text-brand'}`}>{name}: {rs.length} · {money(rs.reduce((a, r) => a + r.amount_cents, 0))}</span> : null; })}</p>
        <p className="text-xs text-slate-500">La sucursal sale de la columna de clasificación del archivo (ej. «Transferencia Viñedos», «Tarjeta Car», «No del Gym»), de la afiliación de la terminal o, en transferencias, del cobro en Caja con el mismo monto; si no se sabe, va a la sucursal elegida. Revisa y cámbiala aquí si hace falta.</p>
        <div className="max-h-80 overflow-auto"><table className="w-full text-xs"><thead className="sticky top-0 bg-slate-50 text-left text-slate-500"><tr><th className="px-2 py-1">Fecha</th><th className="px-2 py-1">Movimiento</th><th className="px-2 py-1 text-right">Depósito</th><th className="px-2 py-1">Tipo</th><th className="px-2 py-1">Sucursal</th></tr></thead>
          <tbody>{preview.rows.map((r, i) => { const setR = (p: Partial<Row>) => setPreview(pv => pv && ({ ...pv, rows: pv.rows.map((x, j) => j === i ? { ...x, ...p } : x) })); return <tr key={i} className={`border-t ${r.co === 'ignorar' ? 'opacity-50' : ''}`}>
            <td className="whitespace-nowrap px-2 py-1">{r.moved_on}{r.time ? ` ${r.time}` : ''}</td><td className="px-2 py-1">{r.description}{(r.tag || r.hint) && <span className="block text-[10px] text-slate-400">{[r.tag, r.hint && `sucursal ${r.hint}`].filter(Boolean).join(' · ')}</span>}</td>
            <td className="px-2 py-1 text-right">{money(r.amount_cents)}</td>
            <td className="px-2 py-1"><select className="rounded border px-1" value={r.kind} onChange={e => setR({ kind: e.target.value })}><option value="transferencia">Transferencia</option><option value="tarjeta">Tarjeta</option><option value="otro">Otro</option></select></td>
            <td className="px-2 py-1"><select className="rounded border px-1" value={r.co} onChange={e => setR({ co: e.target.value })}>{companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}<option value="ignorar">No es del gym</option></select></td></tr>; })}</tbody></table></div>
        <div className="flex gap-2"><button className={btn} disabled={busy} onClick={importIt}>{busy ? 'Importando…' : 'Importar'}</button><button className="rounded-lg border px-3 py-1.5" onClick={() => setPreview(null)}>Cancelar</button></div>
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

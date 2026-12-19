// Lectura de estados de cuenta: Excel/CSV del banco (o una hoja armada a mano) y PDF.
// Funciones puras para poder probarlas sin navegador.

export interface Parsed {
  moved_on: string; description: string; reference: string; amount_cents: number;
  time: string;   // HH:MM si el archivo trae hora
  tag: string;    // clasificación escrita en el archivo (ej. "Transferencia Viñedos", "Tarjeta Car", "No del Gym")
}
const DAY = 86400000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const MES: Record<string, number> = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12, jan: 1, apr: 4, aug: 8, dec: 12 };

export function toDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) return iso(new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), 12)));
  if (typeof v === 'number' && v > 30000 && v < 80000) return iso(new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * DAY));
  const s = String(v ?? '').trim().toLowerCase(); if (!s) return null;
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/ ]([a-z]{3})[a-z]*\.?[-/ ](\d{2,4})/); if (m && MES[m[2]]) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${String(MES[m[2]]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/); if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;   // dd/mm/aaaa
  return null;
}
export function toCents(v: unknown): number {
  if (typeof v === 'number') return Math.round(v * 100);
  const s = String(v ?? '').replace(/[$\s,]/g, '').replace(/^\((.*)\)$/, '-$1'); if (!/^-?\d+(\.\d+)?$/.test(s)) return 0;
  return Math.round(Number(s) * 100);
}
function toTime(v: unknown): string {
  if (v instanceof Date && !isNaN(v.getTime())) return `${String(v.getHours()).padStart(2, '0')}:${String(v.getMinutes()).padStart(2, '0')}`;
  if (typeof v === 'number' && v >= 0 && v < 1) { const m = Math.round(v * 1440); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
  const m = String(v ?? '').match(/(\d{1,2}):(\d{2})/); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}
const txt = (v: unknown) => String(v ?? '').trim();
const RE = {
  dep: /dep[oó]sito|abono|cr[eé]dito|ingreso/i, wd: /retiro|cargo|d[eé]bito|egreso/i, amt: /importe|monto/i, date: /fecha|^d[ií]a$/i, time: /^hora/i,
  desc: /descrip|concepto|detalle|movimiento|nombre/i, ref: /referencia|rastreo|folio|autoriz|clave/i,
  tag: /transferencia|tarjeta|no del gym|no es del|vi[ñn]edos|\bcar\b|efectivo/i,
};

/** Lee una hoja como arreglo de renglones. Acepta varias tablas lado a lado (separadas por columnas vacías),
 *  columna de fecha sin encabezado, hora, y una columna sin título con la clasificación (ej. "Transferencia Viñedos"). */
export function parseStatement(rows: unknown[][]): Parsed[] {
  const hi = rows.slice(0, 40).findIndex(r => r.some(c => RE.dep.test(txt(c)) || RE.amt.test(txt(c))));
  if (hi < 0) throw new Error('No encontré la columna de depósitos (Depósito, Abono o Importe). Revisa que el archivo tenga encabezados.');
  const head = rows[hi]; const data = rows.slice(hi + 1).filter(r => r.some(c => txt(c)));
  const width = Math.max(head.length, ...data.slice(0, 500).map(r => r.length));
  const minFill = Math.max(2, Math.ceil(data.length * 0.05));   // una columna casi vacía (una nota suelta) también separa tablas
  const used = (c: number) => !!txt(head[c]) || data.filter(r => txt(r[c])).length >= minFill;
  // Bloques = grupos de columnas con datos separados por una columna vacía
  const blocks: number[][] = []; let cur: number[] = [];
  for (let c = 0; c < width; c++) { if (used(c)) cur.push(c); else if (cur.length) { blocks.push(cur); cur = []; } }
  if (cur.length) blocks.push(cur);
  const out: Parsed[] = [];
  for (const cols of blocks) {
    const h = (c: number) => txt(head[c]).toLowerCase();
    const find = (re: RegExp) => cols.find(c => re.test(h(c))) ?? -1;
    const cDep = find(RE.dep), cAmt = find(RE.amt), cWd = find(RE.wd);
    if (cDep < 0 && cAmt < 0) continue;
    const share = (c: number, f: (v: unknown) => boolean) => { const vs = data.map(r => r[c]).filter(v => txt(v)); return vs.length ? vs.filter(f).length / vs.length : 0; };
    let cDate = find(RE.date);
    if (cDate < 0) cDate = cols.find(c => !h(c) && share(c, v => !!toDate(v) && !(typeof v === 'number' && v < 30000)) > 0.6) ?? cols.find(c => share(c, v => v instanceof Date || /^\d{1,4}[-/]/.test(txt(v))) > 0.6) ?? -1;
    if (cDate < 0) continue;
    const cTime = find(RE.time), cDesc = find(RE.desc), cRef = find(RE.ref);
    const cTag = cols.find(c => !h(c) && c !== cDate && share(c, v => RE.tag.test(txt(v))) > 0.3) ?? -1;
    for (const r of data) {
      const d = toDate(r[cDate]); if (!d) continue;
      let amt = cDep >= 0 ? toCents(r[cDep]) : 0;
      if (!amt && cAmt >= 0) amt = toCents(r[cAmt]);
      if (cWd >= 0 && toCents(r[cWd]) && !(cDep >= 0 && toCents(r[cDep]))) continue;   // es retiro
      if (amt <= 0) continue;
      out.push({ moved_on: d, amount_cents: amt, time: cTime >= 0 ? toTime(r[cTime]) : '',
        description: txt(r[cDesc]).slice(0, 300), reference: cRef >= 0 ? txt(r[cRef]).replace(/\.0$/, '').slice(0, 100) : '', tag: cTag >= 0 ? txt(r[cTag]) : '' });
    }
  }
  return out;
}

// ---------- PDF ----------
export interface PdfItem { str: string; x: number; y: number; w: number }
/** Convierte el texto posicionado de un PDF (por página) en renglones tipo hoja, usando el renglón de encabezados
 *  (Fecha … Depósitos/Abonos … Retiros … Saldo) para saber en qué columna cae cada monto. */
export function pdfToRows(pages: PdfItem[][]): unknown[][] {
  const out: unknown[][] = []; let header: { label: string; x: number }[] | null = null; let headerOut = false;
  for (const items of pages) {
    const lines: PdfItem[][] = [];
    for (const it of [...items].filter(i => i.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x)) {
      const l = lines.find(L => Math.abs(L[0].y - it.y) < 3); if (l) l.push(it); else lines.push([it]);
    }
    for (const l of lines) l.sort((a, b) => a.x - b.x);
    for (const l of lines) {
      const s = l.map(i => i.str).join(' ').toLowerCase();
      if (/fecha/.test(s) && (RE.dep.test(s) || RE.amt.test(s))) {
        header = l.filter(i => /\w/.test(i.str)).map(i => ({ label: i.str.trim(), x: i.x + i.w / 2 }));
        if (!headerOut) { out.push(header.map(h => h.label)); headerOut = true; }
        continue;
      }
      if (!header) continue;
      const row: string[] = Array(header.length).fill('');
      const first = l[0].str.trim();
      if (!toDate(first) && !toDate(l.slice(0, 3).map(i => i.str.trim()).join(' '))) {
        // continuación de la descripción del movimiento anterior
        const prev = out[out.length - 1]; const di = header.findIndex(h => RE.desc.test(h.label));
        if (prev && prev !== out[0] && di >= 0 && !l.some(i => toCents(i.str))) prev[di] = `${prev[di]} ${l.map(i => i.str).join(' ')}`.trim();
        continue;
      }
      for (const it of l) {
        const cx = it.x + it.w / 2; const isAmt = /^\$?-?[\d,]+\.\d{2}$/.test(it.str.trim());
        let best = 0, bd = Infinity;
        header.forEach((h, i) => { if (isAmt && !(RE.dep.test(h.label) || RE.wd.test(h.label) || RE.amt.test(h.label) || /saldo/i.test(h.label))) return;
          const d = Math.abs(h.x - cx); if (d < bd) { bd = d; best = i; } });
        if (!isAmt) { // texto: a la columna cuyo encabezado empieza antes (las descripciones son largas)
          let k = 0; header.forEach((h, i) => { if (h.x - 40 <= cx) k = i; }); best = RE.dep.test(header[k].label) || RE.wd.test(header[k].label) || /saldo/i.test(header[k].label) ? Math.max(0, header.findIndex(h => RE.desc.test(h.label))) : k;
        }
        row[best] = row[best] ? `${row[best]} ${it.str.trim()}` : it.str.trim();
      }
      // fecha partida en "01 OCT 2026"
      const di = header.findIndex(h => RE.date.test(h.label)); if (di >= 0 && !toDate(row[di])) row[di] = l.slice(0, 3).map(i => i.str.trim()).join(' ');
      out.push(row);
    }
  }
  if (!out.length) throw new Error('No encontré la tabla de movimientos en el PDF (renglón con Fecha y Depósitos/Abonos). Si es un PDF escaneado, descarga el Excel desde la banca en línea.');
  return out;
}

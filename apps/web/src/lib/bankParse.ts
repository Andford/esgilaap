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
  m = s.match(/^(\d{1,2})[-/ ]([a-z0-9]{3,5})\.?[-/ ](\d{2,4})/); if (m) m[2] = m[2].replace(/0/g, 'o').replace(/1/g, 'i').replace(/5/g, 's').replace(/(.)\1+/g, '$1').slice(0, 3); if (m && MES[m[2]]) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${String(MES[m[2]]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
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
const JUNK = /^[\[\]|¡!/\\{}()_—–-]+|[\[\]|¡!/\\{}()_—–]+$/g;      // bordes de tabla que el OCR lee como caracteres
/** "22.973.00" o "135.228,53" (OCR) → "22973.00"; devuelve null si no es un monto con centavos */
function amountToken(t: string): string | null {
  const m = t.replace(/^\$/, '').match(/^-?\d{1,3}(?:[.,\s]\d{3})*[.,]\d{2}$/) ?? t.replace(/^\$/, '').match(/^-?\d+[.,]\d{2}$/);
  if (!m) return null; const x = m[0]; return `${x.slice(0, -3).replace(/[.,\s]/g, '')}.${x.slice(-2)}`;
}
/** Convierte el texto posicionado de un PDF (por página) en renglones tipo hoja, usando el renglón de encabezados
 *  (Fecha … Depósitos/Abonos … Retiros … Saldo) para saber en qué columna cae cada monto. Sirve para PDF con texto
 *  y para el resultado del OCR (pasando una tolerancia de renglón mayor). */
export function pdfToRows(pages: PdfItem[][], tol = 3): unknown[][] {
  const out: unknown[][] = []; let header: { label: string; x: number; x0: number }[] | null = null; let headerOut = false;
  for (const raw of pages) {
    // separa palabras pegadas a bordes de tabla ("0000000|DEPOSITO") y limpia los bordes sueltos
    const items: PdfItem[] = [];
    for (const i of raw) {
      const parts = i.str.split(/[|¡\[\]]+/); let off = 0;
      for (const part of parts) {
        const t = part.replace(JUNK, '').trim(); const k = i.str.indexOf(part, off); off = k + part.length;
        if (t) items.push({ str: t, x: i.x + (i.w * Math.max(0, k)) / Math.max(1, i.str.length), y: i.y, w: (i.w * part.length) / Math.max(1, i.str.length) });
      }
    }
    const lines: PdfItem[][] = [];
    for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
      const l = lines.find(L => Math.abs(L[0].y - it.y) < tol); if (l) l.push(it); else lines.push([it]);
    }
    for (const l of lines) l.sort((a, b) => a.x - b.x);
    let pageHeader = false;   // en cada página, lo que viene antes del encabezado (logotipo, datos del cliente) no se pega al movimiento anterior
    for (const l of lines) {
      const s = l.map(i => i.str).join(' ').toLowerCase();
      if (/p[aá]gina \d+ de \d+|saldo final del periodo|total de movimientos/.test(s)) { pageHeader = false; continue; }   // pie de página o cierre de la tabla
      if (/fecha/.test(s) && (RE.dep.test(s) || RE.amt.test(s))) {
        header = l.filter(i => /\w/.test(i.str)).map(i => ({ label: i.str, x: i.x + i.w / 2, x0: i.x }));
        if (!headerOut) { out.push(header.map(h => h.label)); headerOut = true; }
        pageHeader = true; continue;
      }
      if (!header) continue;
      const isDate = !!(toDate(l[0].str) || toDate(l.slice(0, 3).map(i => i.str).join(' ')));
      const descI = header.findIndex(h => RE.desc.test(h.label));
      if (!isDate) {
        // continuación de la descripción del movimiento anterior
        const prev = out[out.length - 1];
        if (pageHeader && prev && prev !== out[0] && descI >= 0 && !l.some(i => amountToken(i.str))) prev[descI] = `${prev[descI]} ${l.map(i => i.str).join(' ')}`.trim();
        continue;
      }
      pageHeader = true;
      const row: string[] = Array(header.length).fill('');
      const moneyCol = (h: { label: string }) => RE.dep.test(h.label) || RE.wd.test(h.label) || RE.amt.test(h.label) || /saldo/i.test(h.label);
      for (const it of l) {
        const cx = it.x + it.w / 2; const amt = amountToken(it.str);
        let best = 0;
        if (amt) { let bd = Infinity; header.forEach((h, i) => { if (!moneyCol(h)) return; const d = Math.abs(h.x - cx); if (d < bd) { bd = d; best = i; } }); }
        else { header.forEach((h, i) => { if (h.x0 <= it.x + 15) best = i; }); if (moneyCol(header[best])) best = Math.max(0, descI); }
        const v = amt ?? it.str;
        row[best] = row[best] ? `${row[best]} ${v}` : v;
      }
      const di = header.findIndex(h => RE.date.test(h.label));
      if (di >= 0 && !toDate(row[di])) row[di] = l.slice(0, 3).map(i => i.str).join(' ');   // fecha partida en "01 OCT 2026"
      out.push(row);
    }
  }
  if (out.length < 2) throw new Error('No encontré la tabla de movimientos en el PDF (renglón con Fecha y Depósitos/Abonos).');
  fixWithBalances(out);
  return out;
}

/** Revisa cada renglón con el saldo: saldo anterior + depósito − retiro = saldo. Si no cuadra pero el renglón siguiente
 *  confirma el saldo, el número mal leído (OCR) es el depósito o el retiro y se corrige con el saldo. */
export function fixWithBalances(rows: unknown[][]): number {
  const h = (rows[0] as string[]).map(x => String(x));
  const iD = h.findIndex(x => RE.dep.test(x)), iR = h.findIndex(x => RE.wd.test(x)), iS = h.findIndex(x => /saldo/i.test(x));
  if (iD < 0 || iR < 0 || iS < 0) return 0;
  const n = (v: unknown) => (txt(v) ? toCents(v) : 0); const has = (v: unknown) => !!txt(v) && toCents(v) !== 0;
  let fixed = 0;
  for (let i = 2; i < rows.length; i++) {
    const prev = rows[i - 1], cur = rows[i], next = rows[i + 1];
    if (!has(prev[iS]) || !has(cur[iS])) continue;
    const p = n(prev[iS]), d = n(cur[iD]), r = n(cur[iR]), sal = n(cur[iS]);
    if (Math.abs(p + d - r - sal) < 1) continue;
    const nextOk = !!next && has(next[iS]) && Math.abs(sal + n(next[iD]) - n(next[iR]) - n(next[iS])) < 1;
    // "parecido": mismo número de cifras y a lo más 2 distintas (típico error de OCR: 2015 → 2075)
    const alike = (a: number, b: number) => { const x = String(a), y = String(b); return x.length === y.length && [...x].filter((c, k) => c !== y[k]).length <= 2; };
    const set = (col: number, cents: number) => { cur[col] = (cents / 100).toFixed(2); fixed++; };
    if (d && !r) { const v = sal - p; if (v > 0 && (nextOk || alike(v, d))) set(iD, v); }
    else if (r && !d) { const v = p - sal; if (v > 0 && (nextOk || alike(v, r))) set(iR, v); }
    else if (!d && !r) { if (sal > p) set(iD, sal - p); else set(iR, p - sal); }   // el monto no se leyó
  }
  return fixed;
}

/** Estados de cuenta tipo Santander: la descripción trae varias líneas (HORA, REF, CONCEPTO, DEL CLIENTE…).
 *  Saca la hora y la referencia, y deja una descripción corta: "SPEI · cliente · concepto". */
export function tidyBankRow(p: Parsed): Parsed {
  const d = p.description.replace(/\s+/g, ' ');
  const hora = d.match(/HORA\s+(\d{1,2}):(\d{2})/i); const ref = d.match(/\bREF\.?\s+(\w+)/i);
  const concepto = d.match(/CONCEPTO\s+(.+?)(?=\s+RFC\s*[A-Z0-9]|\s+REF\b|\s+CLAVE\b|$)/i); const cliente = d.match(/DEL CLIENTE\s+(.+?)(?=\s+CLAVE\b|\s+REF\b|\s+CONCEPTO\b|\s+RFC\b|$)/i);
  if (!hora && !concepto && !cliente) return { ...p, description: d.slice(0, 300) };
  const head = d.split(/\s+HORA\s+/i)[0].replace(/^ABONO TRANSFERENCIA SPE\w$/i, 'SPEI recibido');
  return { ...p, time: p.time || (hora ? `${hora[1].padStart(2, '0')}:${hora[2]}` : ''), reference: ref ? ref[1] : p.reference,
    description: [head, cliente?.[1], concepto?.[1]].filter(Boolean).join(' · ').slice(0, 300) };
}

/** Total de depósitos que trae el resumen del estado de cuenta ("+Depósitos 585,813.39" o "Abonos $37,306.00"), para comparar con lo leído. */
export function statementDepositTotal(pages: PdfItem[][], tol = 3): number | null {
  let best: number | null = null;
  for (const raw of pages) {
    const lines: PdfItem[][] = [];
    for (const it of [...raw].sort((a, b) => b.y - a.y || a.x - b.x)) { const l = lines.find(L => Math.abs(L[0].y - it.y) < tol); if (l) l.push(it); else lines.push([it]); }
    for (const l of lines) {
      l.sort((a, b) => a.x - b.x);
      for (let i = 0; i < l.length; i++) {
        if (!/^\+?\s*(dep[oó]sitos|abonos)$/i.test(l[i].str.trim())) continue;
        const next = l.slice(i + 1).map(x => amountToken(x.str)).find(Boolean);
        if (next) { const v = Math.round(Number(next) * 100); if (best === null || v > best) best = v; }
      }
    }
  }
  return best;
}

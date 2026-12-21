// Exportar a Excel desde cualquier lista. Los montos van como número con formato de pesos (se pueden sumar en Excel).
export type Cell = string | number | null | undefined | { money: number };
export interface Sheet { name: string; head: string[]; rows: Cell[][] }

export async function downloadXlsx(fileName: string, sheets: Sheet[]) {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  for (const sh of sheets) {
    const data = [sh.head, ...sh.rows.map(r => r.map(c => (c && typeof c === 'object' ? c.money / 100 : c ?? '')))];
    const ws = XLSX.utils.aoa_to_sheet(data);
    // formato de pesos en las columnas de dinero
    sh.rows.forEach((r, i) => r.forEach((c, j) => {
      if (c && typeof c === 'object') { const ref = XLSX.utils.encode_cell({ r: i + 1, c: j }); if (ws[ref]) ws[ref].z = '"$"#,##0.00'; }
    }));
    ws['!cols'] = sh.head.map((h, j) => ({ wch: Math.min(48, Math.max(h.length, ...data.slice(1, 300).map(r => String(r[j] ?? '').length)) + 2) }));
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(1, data.length - 1), c: sh.head.length - 1 } }) };
    XLSX.utils.book_append_sheet(wb, ws, sh.name.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '));
  }
  XLSX.writeFile(wb, fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`);
}
export const stamp = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

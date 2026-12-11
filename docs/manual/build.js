// Genera docs/manual/Manual_ESGILA.docx a partir de contenido.js
// Uso: node docs/manual/build.js
const fs = require('fs');
const path = require('path');
let docx; try { docx = require('docx'); } catch { docx = require(path.join(process.env.NODE_PATH || '', 'docx')); }
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Table, TableRow, TableCell, WidthType, ShadingType, BorderStyle,
  LevelFormat, Bookmark, PageReference, PageBreak, Footer, Header, PageNumber, TabStopType, TabStopPosition } = docx;
const { version, blocks } = require('./contenido.js');

const BRAND = '7E22CE', FONT = 'Arial';
const titles = {}; for (const b of blocks) if (b[0] === 'h1' || b[0] === 'h2') titles[b[1]] = b[2];

// Texto con **negritas** y [[id]] → «Título» (pág. N)
function runs(text, base = {}) {
  const out = []; const re = /\*\*(.+?)\*\*|\[\[([a-z0-9-]+)\]\]/g; let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(new TextRun({ text: text.slice(last, m.index), ...base }));
    if (m[1]) out.push(new TextRun({ text: m[1], bold: true, ...base }));
    else {
      const id = m[2]; if (!titles[id]) throw new Error(`Referencia sin destino: ${id}`);
      out.push(new TextRun({ text: `«${titles[id]}» (pág. `, color: BRAND, ...base }));
      out.push(new TextRun({ children: [new PageReference(id)], color: BRAND, ...base }));
      out.push(new TextRun({ text: ')', color: BRAND, ...base }));
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(new TextRun({ text: text.slice(last), ...base }));
  return out;
}

const W = 9360; // ancho útil (carta, márgenes de 1")
const border = { style: BorderStyle.SINGLE, size: 4, color: 'D9D2E9' };
const borders = { top: border, bottom: border, left: border, right: border };
function table(head, rows) {
  const n = head.length; const widths = n === 2 ? [3000, 6360] : n === 3 ? [2000, 4960, 2400] : Array(n).fill(Math.floor(W / n));
  const cell = (t, i, isHead) => new TableCell({ borders, width: { size: widths[i], type: WidthType.DXA },
    shading: isHead ? { fill: 'EDE4F7', type: ShadingType.CLEAR } : undefined, margins: { top: 60, bottom: 60, left: 100, right: 100 },
    children: [new Paragraph({ children: runs(t, { size: 19, bold: isHead || undefined }) })] });
  return new Table({ width: { size: W, type: WidthType.DXA }, columnWidths: widths,
    rows: [new TableRow({ tableHeader: true, children: head.map((h, i) => cell(h, i, true)) }), ...rows.map(r => new TableRow({ children: r.map((t, i) => cell(t, i, false)) }))] });
}
function box(text, fill, edge, label) {
  return new Paragraph({ shading: { fill, type: ShadingType.CLEAR }, border: { left: { style: BorderStyle.SINGLE, size: 18, color: edge, space: 6 } },
    spacing: { before: 120, after: 160 }, indent: { left: 120, right: 120 }, children: [new TextRun({ text: `${label} `, bold: true }), ...runs(text)] });
}

const body = []; let olN = 0;
for (const b of blocks) {
  const [k] = b;
  if (k === 'h1') body.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: [new Bookmark({ id: b[1], children: [new TextRun(b[2])] })] }));
  else if (k === 'h2') body.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new Bookmark({ id: b[1], children: [new TextRun(b[2])] })] }));
  else if (k === 'h3') body.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun(b[1])] }));
  else if (k === 'p') body.push(new Paragraph({ children: runs(b[1]) }));
  else if (k === 'ul') for (const t of b[1]) body.push(new Paragraph({ numbering: { reference: 'bullets', level: 0 }, children: runs(t) }));
  else if (k === 'ol') { olN++; for (const t of b[1]) body.push(new Paragraph({ numbering: { reference: 'steps', level: 0, instance: olN }, children: runs(t) })); }
  else if (k === 'tip') body.push(box(b[1], 'ECFDF3', '16A34A', 'Consejo:'));
  else if (k === 'warn') body.push(box(b[1], 'FFF7E6', 'D97706', 'Importante:'));
  else if (k === 'table') { body.push(table(b[1], b[2])); body.push(new Paragraph({ spacing: { after: 80 }, children: [] })); }
}

// Índice: capítulos y secciones con su página (referencias que Word/LibreOffice calculan)
const toc = [];
for (const b of blocks) {
  if (b[0] !== 'h1' && b[0] !== 'h2') continue;
  const h1 = b[0] === 'h1';
  toc.push(new Paragraph({ tabStops: [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX, leader: 'dot' }], indent: { left: h1 ? 0 : 360 },
    spacing: { before: h1 ? 140 : 20, after: 20 },
    children: [new TextRun({ text: b[2], bold: h1, size: h1 ? 22 : 20 }), new TextRun({ text: '\t', size: h1 ? 22 : 20 }),
      new TextRun({ children: [new PageReference(b[1])], bold: h1, size: h1 ? 22 : 20 })] }));
}

const cover = [
  new Paragraph({ spacing: { before: 2600 }, alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'ESGILA', bold: true, size: 72, color: BRAND })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 200 }, children: [new TextRun({ text: 'Escuela de Gimnasia de La Laguna', size: 26, color: '555555' })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 600 }, children: [new TextRun({ text: 'Manual de usuario', bold: true, size: 52 })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'App administrativa: alumnas, caja, personal, nómina y reportes', size: 24, color: '555555' })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 1600 }, children: [new TextRun({ text: version, size: 22, color: '777777' })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Documento provisional: se actualiza con cada cambio de la app.', italics: true, size: 20, color: '777777' })] }),
  new Paragraph({ children: [new PageBreak()] }),
  new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Índice')] }),
  ...toc,
];

const doc = new Document({
  creator: 'ESGILA', title: 'Manual de usuario ESGILA', features: { updateFields: true },
  styles: {
    default: { document: { run: { font: FONT, size: 21 }, paragraph: { spacing: { after: 100, line: 276 } } } },
    paragraphStyles: [
      { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 36, bold: true, color: BRAND },
        paragraph: { spacing: { before: 0, after: 240 }, keepNext: true, outlineLevel: 0 } },
      { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 27, bold: true, color: '3B0764' },
        paragraph: { spacing: { before: 300, after: 120 }, keepNext: true, outlineLevel: 1 } },
      { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 23, bold: true, color: '333333' },
        paragraph: { spacing: { before: 200, after: 80 }, keepNext: true, outlineLevel: 2 } },
    ],
  },
  numbering: { config: [
    { reference: 'bullets', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 270 } } } }] },
    { reference: 'steps', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 320 } } } }] },
  ] },
  sections: [{
    properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, bottom: 1300, left: 1440, right: 1440 } }, titlePage: true },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: 'Manual de usuario · ESGILA', size: 16, color: '999999' })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ['Página ', PageNumber.CURRENT], size: 16, color: '999999' })] })] }) },
    children: [...cover, ...body],
  }],
});
const out = path.join(__dirname, 'Manual_ESGILA.docx');
Packer.toBuffer(doc).then(buf => { fs.writeFileSync(out, buf); console.log('Listo:', out); });

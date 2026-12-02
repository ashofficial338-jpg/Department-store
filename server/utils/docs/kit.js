import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { monogram } from '../shopBrand.js';

// Shared drawing kit for the four business documents (Purchase Order, Purchase Invoice, Sales Invoice, Sales Return).
// Each document has its own template file that decides its layout; this file only holds the building blocks
// (A4 page with margins, tables that break across pages and repeat their heading, page numbers, logo, amount in words,
// styled Excel sheets). The PDF is also what Print shows, so print and download always look identical.
// PDF built-in fonts have no rupee sign, so amounts read "Rs. 1,234.00".

export const A4 = { size: 'A4', margins: { top: 42, bottom: 46, left: 40, right: 40 } };
export const INK = '#111827';
export const MUTED = '#6B7280';
export const RULE = '#E5E7EB';

export const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
export const money = (v) => (v === null || v === undefined || v === '' ? '' : `Rs. ${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const amt = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const num = (v, dp = 3) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: dp }));
export const dateText = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '');
export const timeText = (d) => (d ? new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) : '');
export const clean = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[₹]/g, 'Rs.').replace(/[−–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x09\x0A\x0D\x20-\x7E]/g, '');
export const titleCase = (s) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
export const METHOD = { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer', credit: 'Credit', store_credit: 'Store credit' };

// ---------- amount in words (Indian numbering: thousand, lakh, crore) ----------
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function below1000(n) {
  const h = Math.floor(n / 100); const r = n % 100;
  const rest = r < 20 ? ONES[r] : `${TENS[Math.floor(r / 10)]}${r % 10 ? ` ${ONES[r % 10]}` : ''}`;
  return [h ? `${ONES[h]} Hundred` : '', rest].filter(Boolean).join(' ');
}
function wholeWords(n) {
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(`${wholeWords(crore)} Crore`);
  if (lakh) parts.push(`${below1000(lakh)} Lakh`);
  if (thousand) parts.push(`${below1000(thousand)} Thousand`);
  if (n) parts.push(below1000(n));
  return parts.join(' ');
}
export function amountInWords(value) {
  const v = Math.abs(round2(value));
  const rupees = Math.floor(v);
  const paise = Math.round((v - rupees) * 100);
  return `Rupees ${wholeWords(rupees)}${paise ? ` and ${below1000(paise)} Paise` : ''} Only`;
}

// Settings.logo: a data URL (uploaded in System Settings) or a file under server/uploads. Anything else is skipped.
export function logoImage(logo) {
  if (!logo) return null;
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(logo);
  if (m) return Buffer.from(m[2], 'base64');
  if (String(logo).startsWith('/uploads/')) {
    const file = path.resolve(process.cwd(), `.${logo}`);
    if (file.startsWith(path.resolve(process.cwd(), 'uploads')) && fs.existsSync(file)) return fs.readFileSync(file);
  }
  return null;
}

// Shop contact lines from Settings (only the ones filled in).
export const shopLines = (c) => [
  c.address,
  [c.phone && `Ph: ${c.phone}`, c.email].filter(Boolean).join('  |  '),
  [c.gstin && `GSTIN: ${c.gstin}`, c.pan && `PAN: ${c.pan}`].filter(Boolean).join('  |  '),
].filter(Boolean);

// Party block lines (supplier / customer) - skips blanks.
export const partyLines = (p) => [
  p?.address,
  [p?.city, p?.state, p?.pincode].filter(Boolean).join(', '),
  [p?.phone && `Ph: ${p.phone}`, p?.email].filter(Boolean).join('  |  '),
  p?.gstin && `GSTIN: ${p.gstin}`,
].filter(Boolean);

// ---------- PDF canvas ----------
// Creates an A4 PDF and returns helpers bound to it. `running` = text for the small header on continuation pages.
export function createPdf({ title, author, theme, running }) {
  const pdf = new PDFDocument({ size: A4.size, margins: A4.margins, bufferPages: true, info: { Title: clean(title), Author: clean(author) } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });
  const L = A4.margins.left;
  const W = pdf.page.width - A4.margins.left - A4.margins.right;
  const bottom = () => pdf.page.height - A4.margins.bottom - 22; // room for the footer line

  // New page with a small running header so a continued table is never anonymous.
  function newPage() {
    pdf.addPage();
    const y = A4.margins.top - 18;
    pdf.font('Helvetica-Bold').fontSize(8).fillColor(theme.accent).text(clean(running), L, y, { width: W * 0.7, lineBreak: false });
    pdf.font('Helvetica').fontSize(8).fillColor(MUTED).text('continued', L + W * 0.7, y, { width: W * 0.3, align: 'right', lineBreak: false });
    pdf.moveTo(L, y + 12).lineTo(L + W, y + 12).strokeColor(RULE).lineWidth(0.6).stroke();
    pdf.x = L; pdf.y = A4.margins.top;
  }
  const ensure = (h) => { if (pdf.y + h > bottom()) newPage(); };

  // Logo image, or a coloured monogram badge from the Short Name. Returns the width used.
  function logo(company, x, y, size = 48, color = theme.accent, textColor = '#FFFFFF') {
    const img = logoImage(company.logo);
    if (img) {
      try { pdf.image(img, x, y, { fit: [size, size] }); return size; } catch { /* unreadable image - badge below */ }
    }
    pdf.roundedRect(x, y, size, size, size * 0.18).fill(color);
    const mono = clean(monogram(company.shortName || company.companyName));
    pdf.fillColor(textColor).font('Helvetica-Bold').fontSize(mono.length > 1 ? size * 0.38 : size * 0.48)
      .text(mono, x, y + size * (mono.length > 1 ? 0.3 : 0.25), { width: size, align: 'center', lineBreak: false });
    return size;
  }

  // Table with a coloured heading row that repeats on every page; rows never split across pages.
  // columns: [{ label, width?, align?, bold? }], rows: arrays of cell strings (or { text, color, bold }).
  function table(columns, rows, { headFill = theme.soft, headColor = theme.accent, zebra = '#F9FAFB', fontSize = 8.5, border = RULE, empty = 'No items.' } = {}) {
    const fixed = columns.reduce((t, c) => t + (c.width || 0), 0);
    const flex = columns.filter((c) => !c.width).length || 1;
    const widths = columns.map((c) => c.width || (W - fixed) / flex);
    const xs = widths.map((_, i) => L + widths.slice(0, i).reduce((t, w) => t + w, 0));
    const cellText = (c) => clean(c && typeof c === 'object' ? c.text : c);
    const head = () => {
      pdf.font('Helvetica-Bold').fontSize(7.8);
      const h = Math.max(16, ...columns.map((c, i) => pdf.heightOfString(clean(c.label), { width: widths[i] - 8 }))) + 8;
      const y = pdf.y;
      pdf.rect(L, y, W, h).fill(headFill);
      columns.forEach((c, i) => pdf.fillColor(headColor).font('Helvetica-Bold').fontSize(7.8).text(clean(c.label).toUpperCase(), xs[i] + 4, y + 5, { width: widths[i] - 8, align: c.align || 'left' }));
      pdf.x = L; pdf.y = y + h;
    };
    if (pdf.y + 40 > bottom()) newPage();
    head();
    if (!rows.length) { pdf.font('Helvetica').fontSize(9).fillColor(MUTED).text(empty, L + 4, pdf.y + 6); pdf.y += 20; return; }
    rows.forEach((r, ri) => {
      pdf.font('Helvetica').fontSize(fontSize);
      const h = Math.max(15, ...r.map((c, i) => pdf.heightOfString(cellText(c), { width: widths[i] - 8 }))) + 8;
      if (pdf.y + h > bottom()) { newPage(); head(); }
      const y = pdf.y;
      if (zebra && ri % 2 === 1) pdf.rect(L, y, W, h).fill(zebra);
      r.forEach((c, i) => {
        const o = c && typeof c === 'object' ? c : {};
        pdf.fillColor(o.color || INK).font(o.bold || columns[i].bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.size || fontSize)
          .text(cellText(c), xs[i] + 4, y + 4, { width: widths[i] - 8, align: columns[i].align || 'left' });
      });
      pdf.moveTo(L, y + h).lineTo(L + W, y + h).strokeColor(border).lineWidth(0.5).stroke();
      pdf.x = L; pdf.y = y + h;
    });
  }

  // Right-aligned label/value list (totals). rows: [label, value, { strong, color, fill }]
  function totals(rows, { width = Math.min(250, W * 0.45), x = L + W - Math.min(250, W * 0.45) } = {}) {
    for (const [label, value, o = {}] of rows.filter((r) => r && r[1] !== '' && r[1] !== null && r[1] !== undefined)) {
      const h = o.strong ? 22 : 16;
      ensure(h + 2);
      const y = pdf.y;
      if (o.fill) pdf.rect(x, y, width, h).fill(o.fill);
      pdf.fillColor(o.color || (o.strong ? theme.accent : INK)).font(o.strong ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.strong ? 11 : 9)
        .text(clean(label), x + 6, y + (o.strong ? 6 : 3), { width: width * 0.55 - 6, lineBreak: false })
        .text(clean(value), x + width * 0.45, y + (o.strong ? 6 : 3), { width: width * 0.55 - 6, align: 'right', lineBreak: false });
      pdf.x = L; pdf.y = y + h;
    }
  }

  // Signature boxes along the bottom of the last page (or a new page if there is no room).
  function signatures(labels, { company } = {}) {
    ensure(70);
    const y = Math.max(pdf.y + 34, bottom() - 34);
    const gap = 24;
    const w = (W - gap * (labels.length - 1)) / labels.length;
    labels.forEach((label, i) => {
      const x = L + i * (w + gap);
      if (company && i === labels.length - 1) pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(INK).text(`For ${clean(company.companyName)}`, x, y - 30, { width: w, align: 'center' });
      pdf.moveTo(x + 10, y).lineTo(x + w - 10, y).strokeColor(MUTED).lineWidth(0.6).stroke();
      pdf.font('Helvetica').fontSize(8).fillColor(MUTED).text(clean(label), x, y + 4, { width: w, align: 'center' });
    });
    pdf.y = y + 18;
  }

  // Footer on every page: note on the left, document number in the middle, "Page x of y" on the right.
  function finish(footerNote, docRef) {
    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      pdf.switchToPage(i);
      const fy = pdf.page.height - A4.margins.bottom + 8;
      pdf.moveTo(L, fy - 6).lineTo(L + W, fy - 6).strokeColor(RULE).lineWidth(0.6).stroke();
      pdf.font('Helvetica').fontSize(7.2).fillColor(MUTED)
        .text(clean(footerNote), L, fy, { width: W * 0.55, lineBreak: false, height: 10 })
        .text(clean(docRef), L + W * 0.55, fy, { width: W * 0.25, align: 'center', lineBreak: false, height: 10 })
        .text(`Page ${i - range.start + 1} of ${range.count}`, L + W * 0.8, fy, { width: W * 0.2, align: 'right', lineBreak: false, height: 10 });
    }
    pdf.end();
    return done;
  }

  return { pdf, L, W, bottom, newPage, ensure, logo, table, totals, signatures, finish };
}

// ---------- Excel ----------
const argb = (hex) => `FF${hex.replace('#', '').toUpperCase()}`;
// "General" keeps whole numbers clean (1, not "1.") and shows decimals only when there are some (2.5 kg).
export const NUM_FMT = { money: '#,##0.00', qty: 'General', pct: 'General"%"', int: '0' };
const THIN = { style: 'thin', color: { argb: 'FFD1D5DB' } };
export const BOX = { top: THIN, left: THIN, bottom: THIN, right: THIN };

// New workbook whose first sheet carries the document (shop header + title band). addSheet() adds further sheets
// (e.g. Payments) with their own columns. Every sheet is A4, fit to width, repeats its table heading, numbers its pages.
export function createWorkbook({ company, title, number, theme, columns }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = company.companyName; wb.company = company.companyName; wb.title = `${title} ${number || ''}`.trim(); wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true; // Excel recalculates every formula when the file opens
  const main = makeSheet({ wb, company, title, number, theme, columns, sheetName: title });
  main.addSheet = (sheetName, cols) => makeSheet({ wb, company, title, number, theme, columns: cols, sheetName, compact: true });
  return main;
}

function makeSheet({ wb, company, title, number, theme, columns, sheetName, compact = false }) {
  const ws = wb.addWorksheet(sheetName.slice(0, 31), {
    pageSetup: { paperSize: 9, orientation: columns.length > 8 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.2, footer: 0.25 } },
    headerFooter: { oddFooter: `&L${company.companyName}&C${title} ${number || ''}&RPage &P of &N` },
    views: [{ showGridLines: false }],
  });
  ws.columns = columns.map((c) => ({ key: c.key, width: c.width || 14 }));
  const n = columns.length;
  const letter = (i) => ws.getColumn(i).letter;

  // Shop header and the document title band (a compact one-line title on extra sheets).
  const lines = compact ? [] : shopLines(company);
  if (!compact) {
    ws.mergeCells(1, 1, 1, n);
    ws.getCell(1, 1).value = company.companyName;
    ws.getCell(1, 1).font = { bold: true, size: 16, color: { argb: argb(theme.accent) } };
    lines.forEach((t, i) => { ws.mergeCells(2 + i, 1, 2 + i, n); ws.getCell(2 + i, 1).value = t; ws.getCell(2 + i, 1).font = { size: 9, color: { argb: 'FF6B7280' } }; });
  }
  const bandRow = compact ? 1 : 2 + lines.length + 1;
  ws.mergeCells(bandRow, 1, bandRow, n);
  const band = ws.getCell(bandRow, 1);
  band.value = compact ? `${sheetName}  -  ${title} ${number || ''}`.trim() : `${title.toUpperCase()}${number ? `   ${number}` : ''}`;
  band.font = { bold: true, size: compact ? 11 : 13, color: { argb: 'FFFFFFFF' } };
  band.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(theme.accent) } };
  band.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(bandRow).height = compact ? 20 : 24;
  let row = bandRow + 2;

  const api = {
    wb, ws, letter, name: ws.name,
    get row() { return row; },
    skip(k = 1) { row += k; },
    // Two-column details: [[label, value], ...] on the left half and right half.
    // Blank values are skipped. Labels span as many columns as they need (>= 14 characters wide) so none is cut off.
    details(left, right = []) {
      const filled = (list) => list.filter((p) => p && p[1] !== undefined && p[1] !== null && p[1] !== '');
      const L2 = filled(left); const R2 = filled(right);
      const half = Math.max(3, Math.floor(n / 2));
      const labelEnd = (start, limit) => {
        let end = start; let w = ws.getColumn(start).width || 10;
        while (w < 14 && end + 1 < limit) { end += 1; w += ws.getColumn(end).width || 10; }
        return end;
      };
      const leftStart = (ws.getColumn(1).width || 10) < 10 ? 2 : 1; // skip a narrow "#" column
      const max = Math.max(L2.length, R2.length);
      for (let i = 0; i < max; i += 1) {
        const put = (pair, start, last) => {
          if (!pair) return;
          const [label, value, fmt] = pair;
          const le = labelEnd(start, last);
          if (le > start) ws.mergeCells(row, start, row, le);
          ws.getCell(row, start).value = label;
          ws.getCell(row, start).font = { size: 9, color: { argb: 'FF6B7280' } };
          ws.getCell(row, start).alignment = { vertical: 'top' };
          if (last > le + 1) ws.mergeCells(row, le + 1, row, last);
          const v = ws.getCell(row, le + 1);
          v.value = value;
          v.font = { bold: i === 0, size: i === 0 ? 11 : 10 };
          if (fmt) v.numFmt = fmt;
          v.alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
        };
        put(L2[i], leftStart, half);
        put(R2[i], half + 1, n);
        row += 1;
      }
      row += 1;
    },
    heading(text) {
      ws.mergeCells(row, 1, row, n);
      ws.getCell(row, 1).value = text;
      ws.getCell(row, 1).font = { bold: true, size: 10, color: { argb: argb(theme.accent) } };
      row += 1;
    },
    // Items table. columns: [{ header, key, numFmt, align, formula: (r) => 'B5*C5' }]; data rows are objects keyed by column key.
    // Returns { first, last } data rows so totals can SUM them.
    table(cols, data) {
      const headRow = row;
      cols.forEach((c, i) => {
        const cell = ws.getCell(row, i + 1);
        cell.value = c.header;
        cell.font = { bold: true, size: 9, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(theme.accent) } };
        cell.alignment = { vertical: 'middle', horizontal: c.numFmt ? 'right' : 'left', wrapText: true };
        cell.border = BOX;
      });
      ws.getRow(row).height = 20;
      row += 1;
      const first = row;
      data.forEach((d, di) => {
        cols.forEach((c, i) => {
          const cell = ws.getCell(row, i + 1);
          cell.value = c.formula ? { formula: c.formula(row, letter), result: d[c.key] } : (d[c.key] ?? '');
          if (c.numFmt) cell.numFmt = c.numFmt;
          cell.alignment = { vertical: 'top', horizontal: c.numFmt ? 'right' : 'left', wrapText: !c.numFmt };
          cell.border = BOX;
          cell.font = { size: 10 };
          if (di % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF9FAFB' } };
        });
        row += 1;
      });
      const last = Math.max(first, row - 1);
      if (!data.length) row += 1;
      if (!ws.pageSetup.printTitlesRow) ws.pageSetup.printTitlesRow = `${headRow}:${headRow}`;
      row += 1;
      return { first, last };
    },
    // Totals block under the table. rows: [label, { formula, result } | number, { strong, fmt }]. Label sits in
    // the column before `valueCol`. Returns a map label -> cell address (for formulas that refer to a total).
    totals(rows, valueCol = n) {
      const at = {};
      for (const [label, value, o = {}] of rows) {
        if (value === undefined || value === null || value === '') continue;
        const lc = ws.getCell(row, valueCol - 1);
        lc.value = label;
        lc.font = { bold: !!o.strong, size: o.strong ? 11 : 10, color: { argb: o.strong ? argb(theme.accent) : 'FF374151' } };
        lc.alignment = { horizontal: 'right' };
        const vc = ws.getCell(row, valueCol);
        vc.value = typeof value === 'function' ? value(at) : value;
        vc.numFmt = o.fmt || NUM_FMT.money;
        vc.font = { bold: !!o.strong, size: o.strong ? 11 : 10, color: { argb: o.strong ? argb(theme.accent) : 'FF111827' } };
        vc.border = BOX;
        if (o.strong) { vc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(theme.soft) } }; lc.fill = vc.fill; }
        at[label] = `${letter(valueCol)}${row}`;
        row += 1;
      }
      row += 1;
      return at;
    },
    note(text, o = {}) {
      if (!text) return;
      ws.mergeCells(row, 1, row, n);
      const c = ws.getCell(row, 1);
      c.value = text;
      c.font = { size: o.size || 9, italic: !!o.italic, bold: !!o.bold, color: { argb: o.color ? argb(o.color) : 'FF374151' } };
      c.alignment = { wrapText: true, vertical: 'top' };
      ws.getRow(row).height = Math.max(15, Math.ceil(String(text).length / (n * 11)) * 13);
      row += 1;
    },
    async buffer() { return Buffer.from(await wb.xlsx.writeBuffer()); },
  };
  return api;
}

// { formula, result } helper for a SUM over one column of a table.
export const sumOf = (letterOf, col, { first, last }, result) => ({ formula: `SUM(${letterOf(col)}${first}:${letterOf(col)}${last})`, result: round2(result) });

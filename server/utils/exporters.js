import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { toCSV } from './csv.js';
import { getShopBrand } from './shopBrand.js';

// Renders a dashboard dataset ({ title, columns, rows, summary, filtersText }) as CSV, Excel or PDF.
export const EXPORT_FORMATS = {
  csv: { ext: 'csv', mime: 'text/csv; charset=utf-8' },
  xlsx: { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  pdf: { ext: 'pdf', mime: 'application/pdf' },
};

const typeOf = (col, row) => (col.type === 'mixed' ? row.type : col.type);
const NUMERIC = new Set(['currency', 'number', 'int', 'qty', 'days', 'percent']);
// row.tone highlights a row (e.g. stock status): out = red, low = amber.
const TONE = { out: 'FFE4E6', low: 'FEF3C7' };

// Plain-text value for CSV/PDF. PDF's built-in fonts lack the rupee sign, so currency uses "Rs.".
function formatValue(value, type, { forPdf = false } = {}) {
  if (value === null || value === undefined || value === '') return type && type !== 'text' ? 'N/A' : '';
  switch (type) {
    case 'currency': {
      const n = Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return forPdf ? `Rs. ${n}` : n;
    }
    case 'percent': return `${Number(value).toFixed(1)}%`;
    case 'number': return Number(value).toFixed(2);
    case 'int': return String(Math.round(Number(value)));
    case 'qty': return Number(value).toLocaleString('en-IN', { maximumFractionDigits: 3 });
    case 'days': return `${Number(value).toFixed(1)} days`;
    case 'date': return new Date(value).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
    case 'datetime': return new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    default: return String(value);
  }
}

function toCsvString(ds) {
  const meta = [`"${ds.title}"`, `"${ds.filtersText}"`, ''];
  const table = toCSV(ds.rows, ds.columns.map((c) => ({ label: c.label, value: (r) => formatValue(r[c.key], typeOf(c, r)) })));
  const summary = ds.summary.length
    ? ['', '"Summary"', ...ds.summary.map((s) => `"${s.label}","${formatValue(s.value, s.type)}"`)]
    : [];
  // UTF-8 BOM so Excel opens the file with the right encoding.
  return `﻿${[...meta, table, ...summary].join('\n')}`;
}

async function toXlsxBuffer(ds, shopName) {
  const wb = new ExcelJS.Workbook();
  wb.creator = shopName; wb.company = shopName;
  const ws = wb.addWorksheet(ds.title.slice(0, 31).replace(/[\\/*?:[\]]/g, ''));
  ws.addRow([ds.title]).font = { bold: true, size: 14 };
  ws.addRow([ds.filtersText]).font = { italic: true, color: { argb: 'FF666666' } };
  ws.addRow([]);
  const header = ws.addRow(ds.columns.map((c) => c.label));
  header.font = { bold: true };
  header.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3E9D2' } }; });

  const numFmt = { currency: '#,##0.00', number: '0.00', int: '0', qty: 'General', days: '0.0', percent: '0.0"%"', date: 'dd-mmm-yyyy', datetime: 'dd-mmm-yyyy hh:mm' };
  const thin = { style: 'thin', color: { argb: 'FFDDDDDD' } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  header.eachCell((cell, i) => { cell.border = border; if (NUMERIC.has(ds.columns[i - 1]?.type)) cell.alignment = { horizontal: 'right' }; });
  const firstDataRow = header.number + 1;
  ds.rows.forEach((r) => {
    const row = ws.addRow(ds.columns.map((c) => {
      const v = r[c.key];
      const t = typeOf(c, r);
      if (v === null || v === undefined) return null;
      if (t === 'date' || t === 'datetime') return new Date(v);
      if (['currency', 'number', 'int', 'days', 'percent'].includes(t)) return Number(v);
      return v;
    }));
    ds.columns.forEach((c, i) => {
      const fmt = numFmt[typeOf(c, r)];
      if (fmt) row.getCell(i + 1).numFmt = fmt;
    });
    if (r.emphasis) row.font = { bold: true };
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.border = border;
      if (TONE[r.tone]) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${TONE[r.tone]}` } };
    });
  });
  if (ds.rows.length) {
    ws.views = [{ state: 'frozen', ySplit: header.number }];
    ws.autoFilter = { from: { row: header.number, column: 1 }, to: { row: header.number + ds.rows.length, column: ds.columns.length } };
  }
  // Optional totals row: SUM formulas under the listed columns (ds.totalsRow = { label, keys }).
  if (ds.totalsRow && ds.rows.length) {
    const last = firstDataRow + ds.rows.length - 1;
    const row = ws.addRow(ds.columns.map((c, i) => {
      if (i === 0) return ds.totalsRow.label || 'Total';
      if (!ds.totalsRow.keys.includes(c.key)) return null;
      const L = ws.getColumn(i + 1).letter;
      return { formula: `SUM(${L}${firstDataRow}:${L}${last})`, result: ds.rows.reduce((t, r) => t + (Number(r[c.key]) || 0), 0) };
    }));
    row.font = { bold: true };
    ds.columns.forEach((c, i) => { const cell = row.getCell(i + 1); cell.border = border; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3E9D2' } }; if (numFmt[c.type]) cell.numFmt = numFmt[c.type]; });
  }

  if (ds.summary.length) {
    ws.addRow([]);
    ws.addRow(['Summary']).font = { bold: true };
    ds.summary.forEach((s) => {
      const row = ws.addRow([s.label, s.value ?? 'N/A']);
      if (numFmt[s.type] && s.value !== null && s.value !== undefined) row.getCell(2).numFmt = numFmt[s.type];
    });
  }
  if (ds.formula) ws.addRow([ds.formula]).font = { italic: true };

  ws.columns.forEach((col, i) => {
    const c = ds.columns[i];
    col.width = Math.min(45, Math.max(12, (c?.label.length || 10) + 4, ...ds.rows.slice(0, 200).map((r) => String(r[c?.key] ?? '').length + 2)));
  });
  return wb.xlsx.writeBuffer();
}

function toPdfBuffer(ds, shopName) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: ds.columns.length > 5 ? 'landscape' : 'portrait', margin: 36, bufferPages: true });
    const fs8 = ds.columns.length > 12 ? 6.8 : 8; // wide tables use a smaller font so every column fits
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    // Columns share the width equally unless they carry a `weight` (e.g. a wide product-name column).
    const weights = ds.columns.map((c) => c.weight || 1);
    const totalWeight = weights.reduce((t, w) => t + w, 0);
    const colWs = weights.map((w) => (width * w) / totalWeight);
    const colXs = colWs.map((_, i) => left + colWs.slice(0, i).reduce((t, w) => t + w, 0));
    const bottom = () => doc.page.height - doc.page.margins.bottom;

    doc.font('Helvetica-Bold').fontSize(10).fillColor('#4F46E5').text(shopName).fillColor('#000000');
    doc.font('Helvetica-Bold').fontSize(16).text(ds.title);
    doc.font('Helvetica').fontSize(9).fillColor('#555555').text(ds.filtersText).fillColor('#000000');
    if (ds.formula) doc.moveDown(0.3).font('Helvetica-Oblique').fontSize(8).text(ds.formula.replace(/[−]/g, '-').replace(/[÷]/g, '/').replace(/[×]/g, 'x'));
    if (ds.summary.length) {
      doc.moveDown(0.6).font('Helvetica-Bold').fontSize(10).text('Summary');
      doc.font('Helvetica').fontSize(9);
      ds.summary.forEach((s) => doc.text(`${s.label}: ${formatValue(s.value, s.type, { forPdf: true })}`));
    }
    doc.moveDown(0.8);

    const drawRow = (cells, { bold = false, shade = false, tone = null } = {}) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs8);
      const h = Math.max(...cells.map((t, i) => doc.heightOfString(t, { width: colWs[i] - 6 }))) + 6;
      if (doc.y + h > bottom()) { doc.addPage(); if (!bold) drawHeader(); }
      const y = doc.y;
      if (shade) doc.rect(left, y, width, h).fill('#F3E9D2').fillColor('#000000');
      else if (TONE[tone]) doc.rect(left, y, width, h).fill(`#${TONE[tone]}`).fillColor('#000000');
      cells.forEach((t, i) => doc.fillColor('#000000').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs8)
        .text(t, colXs[i] + 3, y + 3, { width: colWs[i] - 6, align: NUMERIC.has(ds.columns[i].type) ? 'right' : 'left' }));
      doc.moveTo(left, y + h).lineTo(left + width, y + h).strokeColor('#DDDDDD').lineWidth(0.5).stroke();
      doc.x = left;
      doc.y = y + h;
    };
    const drawHeader = () => drawRow(ds.columns.map((c) => c.label), { bold: true, shade: true });

    drawHeader();
    if (!ds.rows.length) doc.font('Helvetica').fontSize(9).text('No records for the selected filters.', left, doc.y + 6);
    ds.rows.forEach((r) => drawRow(ds.columns.map((c) => formatValue(r[c.key], typeOf(c, r), { forPdf: true })), { bold: !!r.emphasis, tone: r.tone }));
    if (ds.totalsRow && ds.rows.length) {
      drawRow(ds.columns.map((c, i) => (i === 0 ? ds.totalsRow.label || 'Total' : ds.totalsRow.keys.includes(c.key) ? formatValue(ds.rows.reduce((t, r) => t + (Number(r[c.key]) || 0), 0), c.type, { forPdf: true }) : '')), { bold: true, shade: true });
    }
    if (ds.note) doc.moveDown(0.8).font('Helvetica-Oblique').fontSize(8).text(ds.note, left, doc.y, { width });
    // Page numbers on every page.
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(7.5).fillColor('#777777')
        .text(`${shopName}  |  ${ds.title}`, left, doc.page.height - 26, { width: width * 0.7, lineBreak: false })
        .text(`Page ${i - range.start + 1} of ${range.count}`, left + width * 0.7, doc.page.height - 26, { width: width * 0.3, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

export async function sendExport(res, format, ds, baseName) {
  const fmt = EXPORT_FORMATS[format];
  const filename = `${baseName}.${fmt.ext}`;
  let body;
  // Shop Name read at export time, so downloads always carry the current name from Settings.
  const shopName = format === 'csv' ? '' : (await getShopBrand()).name;
  if (format === 'csv') body = toCsvString(ds);
  else if (format === 'xlsx') body = Buffer.from(await toXlsxBuffer(ds, shopName));
  else body = await toPdfBuffer(ds, shopName);
  res.setHeader('Content-Type', fmt.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(body);
}

export default { EXPORT_FORMATS, sendExport };

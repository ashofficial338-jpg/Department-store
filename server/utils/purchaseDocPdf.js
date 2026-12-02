import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { monogram } from './shopBrand.js';

// A4 business document (Purchase Order, Purchase Invoice, Purchase Return, Extra Purchase) drawn with pdfkit.
// The screen preview shows this same PDF, so preview, print and download always look identical.
// PDF built-in fonts have no rupee sign, so amounts read "Rs. 1,234.00" (as in the other PDF exports).
//
// doc = { title, number, date, status, company: Settings, party: { heading, name, lines[] }, refs: [[label, value]],
//         columns: [{ key, label, width, align }], rows: [{...}], totals: [[label, value, bold?]], notes, footer }

export const money = (v) => (v === null || v === undefined || v === '' ? '' : `Rs. ${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const num = (v, dp = 3) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: dp }));
export const dateText = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '');
const clean = (v) => String(v ?? '').replace(/[₹]/g, 'Rs.').replace(/[−–—]/g, '-');

// Settings.logo: a data URL (uploaded in System Settings) or a file under server/uploads. Anything else is skipped.
function logoImage(logo) {
  if (!logo) return null;
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(logo);
  if (m) return Buffer.from(m[2], 'base64');
  if (logo.startsWith('/uploads/')) {
    const file = path.resolve(process.cwd(), `.${logo}`);
    if (file.startsWith(path.resolve(process.cwd(), 'uploads')) && fs.existsSync(file)) return fs.readFileSync(file);
  }
  return null;
}

export function buildDocumentPdf(doc) {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `${doc.title} ${doc.number || ''}`.trim(), Author: doc.company?.companyName || '' } });
    const chunks = [];
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    const L = pdf.page.margins.left;
    const W = pdf.page.width - L - pdf.page.margins.right;
    const bottom = () => pdf.page.height - pdf.page.margins.bottom - 30;
    const ink = '#111827'; const muted = '#6B7280'; const line = '#D1D5DB'; const shade = '#EEF2FF'; const brand = '#4F46E5';
    const c = doc.company || {};

    // ---- header: logo + company (left), document title + number (right)
    const top = pdf.y;
    let textX = L;
    const img = logoImage(c.logo);
    try {
      if (img) { pdf.image(img, L, top, { fit: [56, 56] }); textX = L + 66; }
    } catch { /* unreadable image: no logo */ }
    if (textX === L) {
      pdf.roundedRect(L, top, 46, 46, 8).fill(brand);
      pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(22).text(clean(monogram(c.shortName || c.companyName)), L, top + 14, { width: 46, align: 'center' });
      textX = L + 56;
    }
    pdf.fillColor(ink).font('Helvetica-Bold').fontSize(15).text(clean(c.companyName), textX, top, { width: W * 0.55 - (textX - L) });
    pdf.font('Helvetica').fontSize(8.5).fillColor(muted);
    for (const t of [c.address, c.gstin ? `GSTIN: ${c.gstin}` : '', c.pan ? `PAN: ${c.pan}` : ''].filter(Boolean)) pdf.text(clean(t), { width: W * 0.55 - (textX - L) });
    const leftBottom = pdf.y;
    pdf.fillColor(brand).font('Helvetica-Bold').fontSize(17).text(clean(doc.title).toUpperCase(), L + W * 0.5, top, { width: W * 0.5, align: 'right' });
    pdf.fillColor(ink).font('Helvetica-Bold').fontSize(10).text(clean(doc.number || ''), { width: W * 0.5, align: 'right' });
    pdf.font('Helvetica').fontSize(9).fillColor(muted);
    if (doc.date) pdf.text(`Date: ${dateText(doc.date)}`, { width: W * 0.5, align: 'right' });
    if (doc.status) pdf.text(`Status: ${clean(doc.status)}`, { width: W * 0.5, align: 'right' });
    pdf.y = Math.max(leftBottom, pdf.y, top + 56) + 10;
    pdf.moveTo(L, pdf.y).lineTo(L + W, pdf.y).strokeColor(brand).lineWidth(1.2).stroke();
    pdf.y += 10;

    // ---- party (left) and references (right)
    const boxTop = pdf.y;
    const half = (W - 12) / 2;
    pdf.font('Helvetica-Bold').fontSize(8).fillColor(muted).text(clean(doc.party?.heading || 'Supplier').toUpperCase(), L, boxTop, { width: half });
    pdf.font('Helvetica-Bold').fontSize(11).fillColor(ink).text(clean(doc.party?.name || '-'), { width: half });
    pdf.font('Helvetica').fontSize(8.5).fillColor(ink);
    for (const t of (doc.party?.lines || []).filter(Boolean)) pdf.text(clean(t), { width: half });
    const partyBottom = pdf.y;
    let ry = boxTop;
    for (const [label, value] of (doc.refs || []).filter((r) => r[1])) {
      pdf.font('Helvetica').fontSize(8.5).fillColor(muted).text(clean(label), L + half + 12, ry, { width: half * 0.45 });
      pdf.font('Helvetica-Bold').fillColor(ink).text(clean(value), L + half + 12 + half * 0.45, ry, { width: half * 0.55, align: 'right' });
      ry = pdf.y + 2;
    }
    pdf.y = Math.max(partyBottom, ry) + 12;

    // ---- items table
    const cols = doc.columns;
    const fixed = cols.reduce((t, col) => t + (col.width || 0), 0);
    const flex = cols.filter((col) => !col.width).length || 1;
    const widths = cols.map((col) => col.width || (W - fixed) / flex);
    const xs = widths.map((_, i) => L + widths.slice(0, i).reduce((t, w) => t + w, 0));
    const drawRow = (cells, { head = false, zebra = false } = {}) => {
      pdf.font(head ? 'Helvetica-Bold' : 'Helvetica').fontSize(head ? 8 : 8.5);
      const h = Math.max(14, ...cells.map((t, i) => pdf.heightOfString(clean(t), { width: widths[i] - 8 }))) + 8;
      if (pdf.y + h > bottom()) { pdf.addPage(); if (!head) drawRow(cols.map((col) => col.label), { head: true }); }
      const y = pdf.y;
      if (head) pdf.rect(L, y, W, h).fill(shade);
      else if (zebra) pdf.rect(L, y, W, h).fill('#FAFAFB');
      cells.forEach((t, i) => pdf.fillColor(head ? brand : ink).font(head ? 'Helvetica-Bold' : 'Helvetica').fontSize(head ? 8 : 8.5)
        .text(clean(t), xs[i] + 4, y + 4, { width: widths[i] - 8, align: cols[i].align || 'left' }));
      pdf.moveTo(L, y + h).lineTo(L + W, y + h).strokeColor(line).lineWidth(0.5).stroke();
      pdf.x = L; pdf.y = y + h;
    };
    drawRow(cols.map((col) => col.label), { head: true });
    if (!doc.rows.length) pdf.font('Helvetica').fontSize(9).fillColor(muted).text('No items.', L + 4, pdf.y + 6);
    doc.rows.forEach((r, i) => drawRow(cols.map((col) => (r[col.key] ?? '')), { zebra: i % 2 === 1 }));

    // ---- totals
    pdf.y += 8;
    const tw = Math.min(260, W * 0.45);
    for (const [label, value, bold] of (doc.totals || []).filter((t) => t[1] !== null && t[1] !== undefined && t[1] !== '')) {
      if (pdf.y + 18 > bottom()) pdf.addPage();
      const y = pdf.y;
      if (bold) pdf.rect(L + W - tw, y - 2, tw, 18).fill(shade);
      pdf.fillColor(bold ? brand : ink).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10.5 : 9)
        .text(clean(label), L + W - tw + 6, y + 2, { width: tw * 0.5 })
        .text(clean(value), L + W - tw * 0.5, y + 2, { width: tw * 0.5 - 6, align: 'right' });
      pdf.y = y + 18;
    }

    // ---- notes and signature
    if (doc.notes) {
      pdf.y += 6;
      if (pdf.y + 40 > bottom()) pdf.addPage();
      pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(muted).text('Notes', L, pdf.y);
      pdf.font('Helvetica').fontSize(8.5).fillColor(ink).text(clean(doc.notes), { width: W * 0.6 });
    }
    if (pdf.y + 60 > bottom()) pdf.addPage();
    const sy = Math.max(pdf.y + 30, bottom() - 30);
    pdf.moveTo(L + W - 170, sy).lineTo(L + W, sy).strokeColor(muted).lineWidth(0.6).stroke();
    pdf.font('Helvetica').fontSize(8.5).fillColor(muted).text(`For ${clean(c.companyName)}`, L + W - 170, sy - 26, { width: 170, align: 'center' });
    pdf.text('Authorised Signatory', L + W - 170, sy + 4, { width: 170, align: 'center' });

    // ---- footer on every page
    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      pdf.switchToPage(i);
      const fy = pdf.page.height - pdf.page.margins.bottom - 12;
      pdf.font('Helvetica').fontSize(7.5).fillColor(muted)
        .text(clean(doc.footer || 'This is a computer-generated document.'), L, fy, { width: W * 0.7, lineBreak: false })
        .text(`Page ${i - range.start + 1} of ${range.count}`, L + W * 0.7, fy, { width: W * 0.3, align: 'right', lineBreak: false });
    }
    pdf.end();
  });
}

export default buildDocumentPdf;

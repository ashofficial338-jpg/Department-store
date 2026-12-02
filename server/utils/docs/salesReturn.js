// Models filled in by populate() below.
import '../../models/Customer.js';
import '../../models/Product.js';
import '../../models/User.js';
import SalesReturn from '../../models/SalesReturn.js';
import ApiError from '../ApiError.js';
import {
  createPdf, createWorkbook, money, amt, num, dateText, timeText, clean, round2, amountInWords, shopLines, partyLines, sumOf, NUM_FMT, METHOD, INK, MUTED,
} from './kit.js';

// SALES RETURN (credit note) - crimson theme, reference strip (return / original invoice), reason and condition per
// line, and a large "Total refund" panel showing how the refund was settled.
const THEME = { accent: '#BE123C', soft: '#FFF1F2', dark: '#881337' };
const CONDITION = { restocked: 'Restocked', damaged: 'Damaged' };

export async function load(id) {
  const ret = await SalesReturn.findById(id).populate('customer').populate('processedBy', 'name')
    .populate('sale', 'invoiceNumber createdAt grandTotal items customer').populate('items.product', 'name sku barcode').lean();
  if (!ret) throw new ApiError(404, 'Sales return not found.');
  const saleItems = ret.sale?.items || [];
  const items = ret.items.map((l, i) => {
    const sl = (Number.isInteger(l.lineIndex) ? saleItems[l.lineIndex] : null)
      || saleItems.find((x) => String(x.product) === String(l.product?._id || l.product)) || {};
    const refund = l.refundAmount ?? 0;
    return {
      sn: i + 1, name: sl.productName || l.product?.name || 'Item', brand: sl.brandName || '', sku: sl.sku || l.product?.sku || '', barcode: l.product?.barcode || '',
      qty: l.quantity, unit: l.unit || sl.unit || '', soldQty: sl.quantity ?? '',
      // Refund per unit = the bill line's amount (incl. GST, after discount) / quantity sold - same rule as the return itself.
      refundRate: sl.totalAmount && sl.quantity ? sl.totalAmount / sl.quantity : (l.quantity ? refund / l.quantity : 0),
      gstRate: sl.gstRate || 0, reason: l.reason || '', condition: CONDITION[l.restockStatus] || 'Restocked', refund,
    };
  });
  const total = ret.totalRefund || 0;
  const dueAdjusted = ret.dueAdjusted || 0;
  return {
    type: 'sales-return', title: 'Sales Return', number: ret.returnNumber, date: ret.createdAt,
    invoiceNumber: ret.sale?.invoiceNumber || '', invoiceDate: ret.sale?.createdAt, invoiceTotal: ret.sale?.grandTotal || 0,
    customer: ret.customer || null, processedBy: ret.processedBy?.name || '', items,
    refundMethod: METHOD[ret.refundMethod] || ret.refundMethod || 'Cash',
    totals: { total, dueAdjusted, refundPaid: ret.refundPaid ?? round2(total - dueAdjusted), qty: round2(items.reduce((t, l) => t + (l.qty || 0), 0)) },
  };
}

export async function pdf(d, company) {
  const k = createPdf({ title: `Sales Return ${d.number}`, author: company.companyName, theme: THEME, running: `${company.companyName}  |  Sales Return ${d.number}` });
  const { pdf: p, L, W } = k;

  // Header: shop (left) | title block with crimson side bar (right)
  const top = p.y;
  const lw = k.logo(company, L, top, 46, THEME.accent);
  p.fillColor(INK).font('Helvetica-Bold').fontSize(14).text(clean(company.companyName), L + lw + 10, top, { width: W * 0.52 - lw - 10 });
  p.font('Helvetica').fontSize(8).fillColor(MUTED);
  for (const t of shopLines(company)) p.text(clean(t), L + lw + 10, p.y + 1, { width: W * 0.52 - lw - 10 });
  const leftBottom = p.y;
  const rx = L + W * 0.58; const rw = W * 0.42;
  p.rect(rx, top, 4, 52).fill(THEME.accent);
  p.fillColor(THEME.accent).font('Helvetica-Bold').fontSize(20).text('SALES RETURN', rx + 14, top + 2, { width: rw - 14, align: 'right' });
  p.fillColor(MUTED).font('Helvetica-Bold').fontSize(8.5).text('CREDIT NOTE', rx + 14, top + 26, { width: rw - 14, align: 'right', characterSpacing: 2 });
  p.fillColor(INK).font('Helvetica-Bold').fontSize(10.5).text(clean(d.number), rx + 14, top + 39, { width: rw - 14, align: 'right' });
  p.y = Math.max(leftBottom, top + 56) + 14;

  // Reference strip: four cells across
  const sy = p.y; const cw = W / 4;
  [['Return no.', d.number], ['Return date', `${dateText(d.date)} ${timeText(d.date)}`], ['Original invoice', d.invoiceNumber || '-'], ['Invoice date', d.invoiceDate ? dateText(d.invoiceDate) : '-']]
    .forEach(([label, value], i) => {
      const x = L + i * cw;
      p.rect(x, sy, cw, 34).fill(i % 2 ? '#FFFFFF' : THEME.soft);
      p.fillColor(THEME.dark).font('Helvetica-Bold').fontSize(7.3).text(label.toUpperCase(), x + 8, sy + 6, { width: cw - 16, lineBreak: false });
      p.fillColor(INK).font('Helvetica-Bold').fontSize(9.5).text(clean(value), x + 8, sy + 18, { width: cw - 16, lineBreak: false });
    });
  p.rect(L, sy, W, 34).strokeColor('#FECDD3').lineWidth(0.8).stroke();
  p.y = sy + 34 + 14;

  // Customer
  const c = d.customer;
  p.fillColor(THEME.accent).font('Helvetica-Bold').fontSize(7.8).text('CUSTOMER', L, p.y, { characterSpacing: 1 });
  p.fillColor(INK).font('Helvetica-Bold').fontSize(11).text(clean(c?.name || 'Walk-in customer'), L, p.y + 2, { width: W * 0.6 });
  p.font('Helvetica').fontSize(8.5);
  const lines = c ? partyLines(c) : [];
  if (lines.length) p.text(clean(lines.join('   |   ')), L, p.y + 1, { width: W });
  p.y += 12;

  // Returned items
  k.table([
    { label: '#', width: 20 }, { label: 'Item returned' }, { label: 'Qty returned', width: 62, align: 'right' }, { label: 'Refund rate', width: 64, align: 'right' },
    { label: 'Reason', width: 100 }, { label: 'Condition', width: 58 }, { label: 'Refund', width: 70, align: 'right', bold: true },
  ], d.items.map((l) => [
    String(l.sn), `${l.name}${l.brand ? ` (${l.brand})` : ''}${l.sku ? `\nSKU: ${l.sku}` : ''}`,
    `${num(l.qty)} ${l.unit}`.trim() + (l.soldQty !== '' ? `\nof ${num(l.soldQty)} sold` : ''), amt(round2(l.refundRate)),
    l.reason || '-', { text: l.condition, color: l.condition === 'Damaged' ? THEME.accent : '#047857', bold: true }, amt(l.refund),
  ]), { headFill: THEME.accent, headColor: '#FFFFFF', border: '#FECDD3' });

  // Total refund panel
  p.y += 14; k.ensure(110);
  const py = p.y;
  p.rect(L, py, W, 50).fill(THEME.soft);
  p.rect(L, py, 5, 50).fill(THEME.accent);
  p.fillColor(THEME.dark).font('Helvetica-Bold').fontSize(9).text('TOTAL REFUND AMOUNT', L + 18, py + 10, { characterSpacing: 1.5 });
  p.fillColor(MUTED).font('Helvetica-Oblique').fontSize(8.3).text(amountInWords(d.totals.total), L + 18, py + 26, { width: W * 0.55 });
  p.fillColor(THEME.accent).font('Helvetica-Bold').fontSize(22).text(money(d.totals.total), L + W * 0.5, py + 14, { width: W * 0.5 - 16, align: 'right', lineBreak: false });
  p.x = L; p.y = py + 62;

  // How it was settled
  k.totals([
    ['Items returned', `${d.items.length} line(s), ${num(d.totals.qty)} qty`],
    d.totals.dueAdjusted > 0.004 ? ['Adjusted against bill due', money(d.totals.dueAdjusted)] : null,
    [`Refunded (${d.refundMethod})`, money(d.totals.refundPaid), { strong: true, color: THEME.accent }],
  ], { x: L + W * 0.5, width: W * 0.5 });
  p.fillColor(MUTED).font('Helvetica').fontSize(8).text(`Original invoice ${clean(d.invoiceNumber)} total: ${money(d.invoiceTotal)}.  Damaged items are not put back into stock.`, L, p.y + 6, { width: W });

  k.signatures(['Customer signature', `Checked by${d.processedBy ? `: ${d.processedBy}` : ''}`, 'Authorised Signatory'], { company });
  return k.finish('Sales Return / Credit Note - computer generated.', d.number);
}

export async function xlsx(d, company) {
  const cols = [
    { key: 'sn', header: '#', width: 5 }, { key: 'name', header: 'Item returned', width: 28 }, { key: 'sku', header: 'SKU', width: 12 },
    { key: 'barcode', header: 'Barcode', width: 15 }, { key: 'qty', header: 'Qty returned', width: 11, numFmt: NUM_FMT.qty }, { key: 'unit', header: 'Unit', width: 7 },
    { key: 'refundRate', header: 'Refund rate (incl. GST)', width: 14, numFmt: NUM_FMT.money }, { key: 'reason', header: 'Reason', width: 24 },
    { key: 'condition', header: 'Condition', width: 11 },
    { key: 'refund', header: 'Refund amount', width: 15, numFmt: NUM_FMT.money, formula: (r, c) => `ROUND(${c(5)}${r}*${c(7)}${r},2)` },
  ];
  const x = createWorkbook({ company, title: 'Sales Return', number: d.number, theme: THEME, columns: cols });
  const cust = d.customer;
  x.details(
    [['Customer', cust?.name || 'Walk-in customer'], ['Address', cust ? partyLines(cust).join(', ') : ''], ['Processed by', d.processedBy]],
    [['Return no.', d.number], ['Return date', `${dateText(d.date)} ${timeText(d.date)}`], ['Original invoice', d.invoiceNumber], ['Invoice date', d.invoiceDate ? dateText(d.invoiceDate) : '']],
  );
  const range = x.table(cols, d.items);
  const c = x.letter;
  x.totals([
    ['Total quantity returned', sumOf(c, 5, range, d.totals.qty), { fmt: NUM_FMT.qty }],
    ['TOTAL REFUND AMOUNT', sumOf(c, 10, range, d.totals.total), { strong: true }],
    ['Adjusted against bill due', d.totals.dueAdjusted || undefined],
    [`Refunded (${d.refundMethod})`, (t) => ({ formula: `${t['TOTAL REFUND AMOUNT']}${t['Adjusted against bill due'] ? `-${t['Adjusted against bill due']}` : ''}`, result: d.totals.refundPaid })],
  ]);
  x.note(`Amount in words: ${amountInWords(d.totals.total)}`, { italic: true });
  x.note('Damaged items are not put back into stock.', { color: '#6B7280' });
  return x.buffer();
}

export default { load, pdf, xlsx };

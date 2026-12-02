// Models filled in by populate() below.
import '../../models/Customer.js';
import '../../models/Product.js';
import '../../models/User.js';
import Sale from '../../models/Sale.js';
import SalesReturn from '../../models/SalesReturn.js';
import ApiError from '../ApiError.js';
import {
  createPdf, createWorkbook, money, amt, num, dateText, timeText, clean, round2, amountInWords, shopLines, partyLines, sumOf, NUM_FMT, METHOD, INK, MUTED, RULE,
} from './kit.js';

// SALES INVOICE (tax invoice) - premium dark header with logo, bill-to card, SKU / barcode columns, GST summary by rate,
// grand-total panel, payments received and payment status.
const THEME = { accent: '#4F46E5', soft: '#EEF2FF', dark: '#0F172A' };
const STATUS_COLOR = { Paid: '#047857', 'Partially Paid': '#B45309', Unpaid: '#B91C1C', Cancelled: '#6B7280', Returned: '#6B7280' };

export function salePaymentStatus(sale) {
  if (sale.status === 'cancelled') return 'Cancelled';
  if (sale.status === 'returned') return 'Returned';
  if ((sale.amountDue || 0) <= 0.004) return 'Paid';
  return (sale.amountPaid || 0) > 0.004 || (sale.receipts || []).length ? 'Partially Paid' : 'Unpaid';
}

export async function load(id) {
  const sale = await Sale.findById(id).populate('customer').populate('cashier', 'name')
    .populate('items.product', 'name sku barcode hsn').populate('receipts.receivedBy', 'name').lean();
  if (!sale) throw new ApiError(404, 'Sales invoice not found.');
  const returns = await SalesReturn.find({ sale: sale._id }).select('returnNumber totalRefund createdAt').sort({ createdAt: 1 }).lean();
  const items = sale.items.map((l, i) => {
    const gross = l.grossAmount ?? round2(l.quantity * l.unitPrice);
    const discount = l.discountAmount ?? 0;
    const taxable = l.taxableAmount ?? round2(gross - discount);
    const gst = l.taxAmount ?? round2((l.cgst || 0) + (l.sgst || 0) + (l.igst || 0));
    return {
      sn: i + 1, name: l.productName || l.product?.name || 'Item', brand: l.brandName || '', sku: l.sku || l.product?.sku || '', barcode: l.product?.barcode || '',
      hsn: l.product?.hsn || '', qty: l.quantity, unit: l.unit || '', rate: l.unitPrice, rateUnit: l.rateUnit || '',
      gross, discount, taxable, gstRate: l.gstRate || 0, cgst: l.cgst || 0, sgst: l.sgst || 0, igst: l.igst || 0, gst, total: l.totalAmount ?? round2(taxable + gst),
    };
  });
  // GST summary by rate (what a tax invoice shows under the items).
  const byRate = new Map();
  for (const l of items) {
    const r = byRate.get(l.gstRate) || { rate: l.gstRate, taxable: 0, cgst: 0, sgst: 0, igst: 0, gst: 0 };
    r.taxable += l.taxable; r.cgst += l.cgst; r.sgst += l.sgst; r.igst += l.igst; r.gst += l.gst;
    byRate.set(l.gstRate, r);
  }
  const gstSummary = [...byRate.values()].sort((a, b) => a.rate - b.rate).map((r) => ({ ...r, taxable: round2(r.taxable), cgst: round2(r.cgst), sgst: round2(r.sgst), igst: round2(r.igst), gst: round2(r.gst) }));
  const payments = [
    ...(sale.payments || []).filter((p) => p.method !== 'credit' && p.amount > 0).map((p) => ({ date: sale.createdAt, method: METHOD[p.method] || p.method, ref: p.referenceId || 'At billing', amount: p.amount })),
    ...(sale.receipts || []).map((r) => ({ date: r.receivedAt, method: METHOD[r.method] || r.method, ref: r.voucherNumber || 'Receipt', amount: r.amount })),
  ];
  return {
    type: 'sales-invoice', title: 'Tax Invoice', number: sale.invoiceNumber, date: sale.createdAt, customer: sale.customer || null,
    cashier: sale.cashier?.name || '', interState: !!sale.isInterState, items, gstSummary, payments,
    returns: returns.map((r) => ({ number: r.returnNumber, amount: r.totalRefund, date: r.createdAt })),
    notes: sale.notes || '',
    totals: {
      subtotal: sale.subtotal ?? round2(items.reduce((t, l) => t + l.gross, 0)), discount: sale.discount ?? round2(items.reduce((t, l) => t + l.discount, 0)),
      taxable: sale.taxableAmount ?? round2(items.reduce((t, l) => t + l.taxable, 0)), cgst: sale.cgst || 0, sgst: sale.sgst || 0, igst: sale.igst || 0,
      gst: sale.taxAmount || 0, roundOff: sale.roundOff || 0, grand: sale.grandTotal || 0,
      received: round2(payments.reduce((t, p) => t + p.amount, 0)), due: sale.amountDue || 0,
    },
    paymentStatus: salePaymentStatus(sale),
  };
}

export async function pdf(d, company) {
  const k = createPdf({ title: `Invoice ${d.number}`, author: company.companyName, theme: THEME, running: `${company.companyName}  |  Invoice ${d.number}` });
  const { pdf: p, L, W } = k;

  // Dark premium header band
  const top = p.y; const bh = 84;
  p.rect(L, top, W, bh).fill(THEME.dark);
  p.rect(L, top + bh, W, 3).fill(THEME.accent);
  const lw = k.logo(company, L + 14, top + 16, 52, THEME.accent);
  p.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(16).text(clean(company.companyName), L + 28 + lw, top + 14, { width: W * 0.56 - lw - 28 });
  p.font('Helvetica').fontSize(7.8).fillColor('#CBD5E1');
  for (const t of shopLines(company)) p.text(clean(t), L + 28 + lw, p.y + 1, { width: W * 0.56 - lw - 28 });
  p.fillColor('#A5B4FC').font('Helvetica-Bold').fontSize(8).text(d.gstSummary.some((g) => g.gst > 0) ? 'TAX INVOICE' : 'INVOICE', L + W * 0.56, top + 16, { width: W * 0.44 - 16, align: 'right', characterSpacing: 2 });
  p.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(17).text(clean(d.number), L + W * 0.56, top + 30, { width: W * 0.44 - 16, align: 'right' });
  p.font('Helvetica').fontSize(8.5).fillColor('#CBD5E1').text(`${dateText(d.date)}  ${timeText(d.date)}`, L + W * 0.56, top + 54, { width: W * 0.44 - 16, align: 'right' });
  p.y = top + bh + 16;

  // Bill to (card) | invoice details + payment status pill
  const cTop = p.y; const cw = W * 0.5;
  const c = d.customer;
  p.roundedRect(L, cTop, cw, 72, 6).fill('#F8FAFC');
  p.fillColor(THEME.accent).font('Helvetica-Bold').fontSize(7.8).text('BILL TO', L + 10, cTop + 9, { characterSpacing: 1 });
  p.fillColor(INK).font('Helvetica-Bold').fontSize(11.5).text(clean(c?.name || 'Walk-in customer'), L + 10, p.y + 3, { width: cw - 20 });
  p.font('Helvetica').fontSize(8.5).fillColor(INK);
  for (const t of (c ? partyLines(c) : []).slice(0, 3)) p.text(clean(t), L + 10, p.y + 1, { width: cw - 20 });
  const cardBottom = Math.max(cTop + 72, p.y + 8);
  if (cardBottom > cTop + 72) p.roundedRect(L, cTop, cw, cardBottom - cTop, 6).strokeColor(RULE).stroke();

  const fx = L + cw + 18; const fw = W - cw - 18;
  let fy = cTop + 2;
  for (const [label, value] of [['Invoice no.', d.number], ['Invoice date', dateText(d.date)], ['Billed by', d.cashier || '-'], ['Place of supply', d.interState ? 'Inter-state (IGST)' : 'Intra-state (CGST + SGST)']]) {
    p.fillColor(MUTED).font('Helvetica').fontSize(8.5).text(label, fx, fy, { width: fw * 0.42 });
    p.fillColor(INK).font('Helvetica-Bold').text(clean(value), fx + fw * 0.42, fy, { width: fw * 0.58, align: 'right' });
    fy = p.y + 3;
  }
  const color = STATUS_COLOR[d.paymentStatus] || MUTED;
  const pillW = 96;
  p.roundedRect(fx + fw - pillW, fy + 2, pillW, 18, 9).fill(color);
  p.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.5).text(d.paymentStatus.toUpperCase(), fx + fw - pillW, fy + 7, { width: pillW, align: 'center', lineBreak: false });
  p.x = L; p.y = Math.max(cardBottom, fy + 24) + 14;

  // Items
  k.table([
    { label: '#', width: 20 }, { label: 'Description' }, { label: 'SKU / Barcode', width: 74 }, { label: 'Qty', width: 46, align: 'right' },
    { label: 'Rate', width: 54, align: 'right' }, { label: 'Disc', width: 44, align: 'right' }, { label: 'Taxable', width: 58, align: 'right' },
    { label: 'GST', width: 52, align: 'right' }, { label: 'Amount', width: 62, align: 'right', bold: true },
  ], d.items.map((l) => [
    String(l.sn), `${l.name}${l.brand ? `\n${l.brand}` : ''}`, [l.sku, l.barcode].filter(Boolean).join('\n') || '-', `${num(l.qty)} ${l.unit}`.trim(),
    `${amt(l.rate)}${l.rateUnit ? `/${l.rateUnit}` : ''}`, l.discount ? amt(l.discount) : '-', amt(l.taxable), `${amt(l.gst)}\n@ ${num(l.gstRate, 2)}%`, amt(l.total),
  ]), { headFill: THEME.soft, headColor: THEME.dark });

  // GST summary (left) | totals (right)
  // Reserve the whole block (GST summary + words + payments | totals) so its two columns stay on one page.
  p.y += 12; k.ensure(Math.max(190, 70 + 14 * (d.gstSummary.length + 1) + 13 * (Math.max(1, d.payments.length) + d.returns.length + 2)));
  const sy = p.y; const gw = W * 0.5;
  p.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.8).text('GST SUMMARY', L, sy, { characterSpacing: 1 });
  let gy = p.y + 4;
  const gcols = d.interState ? [['Rate', 0.2], ['Taxable', 0.4], ['IGST', 0.4]] : [['Rate', 0.16], ['Taxable', 0.3], ['CGST', 0.27], ['SGST', 0.27]];
  const gRow = (cells, bold) => {
    let x = L;
    cells.forEach((t, i) => { const w = gw * gcols[i][1]; p.fillColor(bold ? THEME.dark : INK).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).text(clean(t), x + 3, gy + 3, { width: w - 6, align: i ? 'right' : 'left' }); x += w; });
    p.moveTo(L, gy + 14).lineTo(L + gw, gy + 14).strokeColor(RULE).lineWidth(0.5).stroke();
    gy += 14;
  };
  p.rect(L, gy, gw, 14).fill('#F1F5F9');
  gRow(gcols.map((g) => g[0]), true);
  for (const g of d.gstSummary) gRow(d.interState ? [`${num(g.rate, 2)}%`, amt(g.taxable), amt(g.igst)] : [`${num(g.rate, 2)}%`, amt(g.taxable), amt(g.cgst), amt(g.sgst)]);
  p.y = gy + 10;
  p.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.8).text('AMOUNT IN WORDS', L, p.y);
  p.fillColor(INK).font('Helvetica-Oblique').fontSize(8.8).text(amountInWords(d.totals.grand), L, p.y + 2, { width: gw });

  // Payments received (left column, compact) - date, mode, reference, amount per line.
  p.y += 8;
  p.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.8).text('PAYMENT', L, p.y, { characterSpacing: 1 });
  p.y += 3;
  const payRow = (cells, o = {}) => {
    k.ensure(14);
    const y = p.y; const ws = [0.22, 0.2, 0.33, 0.25];
    let x = L;
    cells.forEach((t, i) => {
      p.fillColor(o.color || INK).font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).text(clean(t), x + 2, y + 2, { width: gw * ws[i] - 4, align: i === 3 ? 'right' : 'left', lineBreak: false });
      x += gw * ws[i];
    });
    p.moveTo(L, y + 13).lineTo(L + gw, y + 13).strokeColor(RULE).lineWidth(0.4).stroke();
    p.x = L; p.y = y + 13;
  };
  if (!d.payments.length) payRow(['-', 'Credit sale', 'No payment yet', '-'], { color: MUTED });
  for (const x of d.payments) payRow([dateText(x.date), x.method, x.ref, amt(x.amount)]);
  payRow(['', '', 'Amount received', amt(d.totals.received)], { bold: true });
  for (const r of d.returns) payRow([dateText(r.date), 'Return', r.number, amt(r.amount)], { color: MUTED });
  payRow(['', '', 'Balance due', amt(d.totals.due)], { bold: true, color });
  const leftEnd = p.y;

  p.y = sy;
  const tx = L + W * 0.56; const tw = W * 0.44;
  k.totals([
    ['Subtotal', money(d.totals.subtotal)],
    d.totals.discount > 0.004 ? ['Discount', `- ${money(d.totals.discount)}`] : null,
    ['Taxable value', money(d.totals.taxable)],
    ...(d.interState ? [['IGST', money(d.totals.igst)]] : [['CGST', money(d.totals.cgst)], ['SGST', money(d.totals.sgst)]]),
    Math.abs(d.totals.roundOff) > 0.004 ? ['Round off', money(d.totals.roundOff)] : null,
  ], { x: tx, width: tw });
  // Grand total panel
  const gty = p.y + 4;
  p.rect(tx, gty, tw, 30).fill(THEME.dark);
  p.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10).text('GRAND TOTAL', tx + 10, gty + 10, { width: tw * 0.45, lineBreak: false });
  p.fontSize(13).text(money(d.totals.grand), tx + tw * 0.4, gty + 8.5, { width: tw * 0.6 - 10, align: 'right', lineBreak: false });
  p.x = L; p.y = Math.max(leftEnd, gty + 30) + 14;

  if (d.notes) { k.ensure(30); p.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.8).text('NOTES', L, p.y + 4); p.fillColor(INK).font('Helvetica').fontSize(8.5).text(clean(d.notes), L, p.y + 1, { width: W * 0.7 }); }
  k.ensure(20);
  p.fillColor(THEME.accent).font('Helvetica-Bold').fontSize(9.5).text(`Thank you for shopping with ${clean(company.companyName)}!`, L, p.y + 10, { width: W, align: 'center' });
  k.signatures(['Customer signature', 'Authorised Signatory'], { company });
  return k.finish('This is a computer-generated invoice.', d.number);
}

export async function xlsx(d, company) {
  const cols = [
    { key: 'sn', header: '#', width: 5 }, { key: 'name', header: 'Description', width: 28 }, { key: 'brand', header: 'Brand', width: 12 },
    { key: 'sku', header: 'SKU', width: 12 }, { key: 'barcode', header: 'Barcode', width: 15 }, { key: 'qty', header: 'Qty', width: 9, numFmt: NUM_FMT.qty },
    { key: 'unit', header: 'Unit', width: 7 }, { key: 'rate', header: 'Rate', width: 11, numFmt: NUM_FMT.money }, { key: 'rateUnit', header: 'Rate per', width: 8 },
    { key: 'gross', header: 'Gross', width: 12, numFmt: NUM_FMT.money }, { key: 'discount', header: 'Discount', width: 11, numFmt: NUM_FMT.money },
    { key: 'taxable', header: 'Taxable value', width: 13, numFmt: NUM_FMT.money, formula: (r, c) => `ROUND(${c(10)}${r}-${c(11)}${r},2)` },
    { key: 'gstRate', header: 'GST %', width: 7, numFmt: NUM_FMT.pct }, { key: 'gst', header: 'GST', width: 11, numFmt: NUM_FMT.money },
    { key: 'total', header: 'Amount', width: 13, numFmt: NUM_FMT.money, formula: (r, c) => `ROUND(${c(12)}${r}+${c(14)}${r},2)` },
  ];
  const x = createWorkbook({ company, title: 'Tax Invoice', number: d.number, theme: THEME, columns: cols });
  const cust = d.customer;
  x.details(
    [['Bill to', cust?.name || 'Walk-in customer'], ['Address', cust ? partyLines(cust).join(', ') : ''], ['Billed by', d.cashier]],
    [['Invoice no.', d.number], ['Invoice date', `${dateText(d.date)} ${timeText(d.date)}`], ['Place of supply', d.interState ? 'Inter-state (IGST)' : 'Intra-state (CGST + SGST)'], ['Payment status', d.paymentStatus]],
  );
  const range = x.table(cols, d.items);
  const c = x.letter;
  x.totals([
    ['Subtotal', sumOf(c, 10, range, d.totals.subtotal)],
    ['Discount', sumOf(c, 11, range, d.totals.discount)],
    ['Taxable value', sumOf(c, 12, range, d.totals.taxable)],
    ...(d.interState ? [['IGST', d.totals.igst]] : [['CGST', d.totals.cgst], ['SGST', d.totals.sgst]]),
    ['Total GST', sumOf(c, 14, range, d.totals.gst)],
    ['Round off', d.totals.roundOff || 0],
    ['Grand total', (t) => ({ formula: `${t['Taxable value']}+${t['Total GST']}+${t['Round off']}`, result: d.totals.grand }), { strong: true }],
  ]);
  x.note(`Amount in words: ${amountInWords(d.totals.grand)}`, { italic: true });

  const gCols = [
    { key: 'rate', header: 'GST %', width: 10, numFmt: NUM_FMT.pct }, { key: 'taxable', header: 'Taxable value', width: 16, numFmt: NUM_FMT.money },
    { key: 'cgst', header: 'CGST', width: 14, numFmt: NUM_FMT.money }, { key: 'sgst', header: 'SGST', width: 14, numFmt: NUM_FMT.money },
    { key: 'igst', header: 'IGST', width: 14, numFmt: NUM_FMT.money }, { key: 'gst', header: 'Total GST', width: 14, numFmt: NUM_FMT.money, formula: (r, l) => `${l(3)}${r}+${l(4)}${r}+${l(5)}${r}` },
  ];
  const gs = x.addSheet('GST Summary', gCols);
  const gr = gs.table(gCols, d.gstSummary);
  gs.totals([['Total GST', sumOf(gs.letter, 6, gr, d.totals.gst), { strong: true }]]);

  const pCols = [
    { key: 'date', header: 'Date', width: 14 }, { key: 'method', header: 'Mode', width: 16 }, { key: 'ref', header: 'Reference', width: 22 },
    { key: 'amount', header: 'Amount', width: 16, numFmt: NUM_FMT.money },
  ];
  const ps = x.addSheet('Payments', pCols);
  const pr = ps.table(pCols, d.payments.map((p) => ({ ...p, date: dateText(p.date) })));
  const recCell = ps.totals([['Amount received', d.payments.length ? sumOf(ps.letter, 4, pr, d.totals.received) : 0, { strong: true }]])['Amount received'];

  x.heading('Payment summary');
  x.totals([
    ['Amount received', { formula: `'Payments'!${recCell}`, result: d.totals.received }],
    ...d.returns.map((r) => [`Return ${r.number}`, r.amount]),
    ['Balance due', d.totals.due, { strong: true }],
    ['Payment status', d.paymentStatus, { fmt: '@' }],
  ]);
  return x.buffer();
}

export default { load, pdf, xlsx };

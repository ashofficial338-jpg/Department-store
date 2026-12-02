// Models filled in by populate() below.
import '../../models/Vendor.js';
import '../../models/Product.js';
import '../../models/Brand.js';
import '../../models/User.js';
import PurchaseInvoice from '../../models/PurchaseInvoice.js';
import ApiError from '../ApiError.js';
import { invoiceDue } from '../payables.js';
import {
  createPdf, createWorkbook, money, amt, num, dateText, clean, round2, amountInWords, shopLines, partyLines, sumOf, NUM_FMT, METHOD, INK, MUTED,
} from './kit.js';
import { gstSplit } from './purchaseOrder.js';

// PURCHASE INVOICE - teal banner, payment-status stamp, batch / expiry columns, payment history and balance panel.
const THEME = { accent: '#0F766E', soft: '#F0FDFA', dark: '#134E4A' };
const STATUS_COLOR = { Paid: '#047857', 'Partially Paid': '#B45309', Unpaid: '#B91C1C', Cancelled: '#6B7280' };

export function paymentStatus(inv, due) {
  if (inv.status === 'cancelled') return 'Cancelled';
  if (due <= 0.004) return 'Paid';
  return (inv.amountPaid || 0) > 0.004 ? 'Partially Paid' : 'Unpaid';
}
const RECEIPT_LABEL = { pending_receipt: 'Goods pending', partially_received: 'Partly received', received: 'Received', cancelled: 'Cancelled' };

export async function load(id) {
  const inv = await PurchaseInvoice.findById(id).populate('vendor').populate('items.product', 'name sku barcode hsn')
    .populate('items.brand', 'name').populate('createdBy', 'name').populate('payments.paidBy', 'name').lean();
  if (!inv) throw new ApiError(404, 'Purchase invoice not found.');
  const items = inv.items.map((l, i) => {
    const taxable = l.taxableAmount ?? round2(l.quantity * l.unitPrice);
    const listRate = l.listPrice ?? l.unitPrice;
    return {
      sn: i + 1, name: l.product?.name || 'Item', sku: l.product?.sku || '', brand: l.brand?.name || '', batch: l.batchNumber || '',
      expiry: l.expiryDate ? dateText(l.expiryDate) : '', qty: l.quantity, unit: l.unit || '', listRate, discPct: l.discountPercent || 0, rate: l.unitPrice,
      gross: round2(l.quantity * listRate), taxable, gstRate: l.gstRate || 0, gst: l.taxAmount ?? 0, total: l.totalAmount ?? taxable,
    };
  });
  const gross = round2(items.reduce((t, l) => t + l.gross, 0));
  const due = inv.status === 'cancelled' ? 0 : round2(invoiceDue(inv));
  return {
    type: 'purchase-invoice', title: 'Purchase Invoice', number: inv.invoiceNumber, date: inv.invoiceDate || inv.createdAt,
    supplierBillNo: inv.vendorInvoiceNumber || '', poNumber: inv.poNumber || '', receipt: RECEIPT_LABEL[inv.status] || inv.status,
    supplier: inv.vendor || {}, items, notes: inv.notes || '', enteredBy: inv.createdBy?.name || '',
    payments: (inv.payments || []).map((p) => ({ date: p.paidAt, method: METHOD[p.method] || p.method, voucher: p.voucherNumber || '', amount: p.amount, by: p.paidBy?.name || '', atEntry: !!p.atEntry })),
    totals: {
      gross, discount: round2(gross - (inv.subtotal || 0)), taxable: inv.subtotal || 0, gst: inv.taxAmount || 0, grand: inv.grandTotal || 0,
      paid: inv.amountPaid || 0, returned: inv.returnedAmount || 0, due,
    },
    paymentStatus: paymentStatus(inv, due),
  };
}

export async function pdf(d, company) {
  const k = createPdf({ title: `${d.title} ${d.number}`, author: company.companyName, theme: THEME, running: `${company.companyName}  |  Purchase Invoice ${d.number}` });
  const { pdf: p, L, W } = k;

  // Full-width teal banner: logo + shop (white) | title + number
  const top = p.y; const bh = 74;
  p.rect(L, top, W, bh).fill(THEME.accent);
  const lw = k.logo(company, L + 12, top + 12, 50, '#FFFFFF', THEME.accent);
  p.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(14).text(clean(company.companyName), L + 24 + lw, top + 13, { width: W * 0.5 - lw - 24 });
  p.font('Helvetica').fontSize(7.8).fillColor('#CCFBF1');
  for (const t of shopLines(company)) p.text(clean(t), L + 24 + lw, p.y + 1, { width: W * 0.5 - lw - 24 });
  p.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(19).text('PURCHASE INVOICE', L + W * 0.5, top + 14, { width: W * 0.5 - 14, align: 'right' });
  p.font('Helvetica').fontSize(10).fillColor('#CCFBF1').text(clean(d.number), L + W * 0.5, top + 38, { width: W * 0.5 - 14, align: 'right' });
  p.text(dateText(d.date), L + W * 0.5, top + 52, { width: W * 0.5 - 14, align: 'right' });
  p.y = top + bh + 14;

  // Supplier (left) | invoice facts (right) with the payment-status stamp
  const sTop = p.y; const half = W * 0.55;
  const s = d.supplier;
  p.fillColor(THEME.accent).font('Helvetica-Bold').fontSize(7.8).text('BILLED BY (SUPPLIER)', L, sTop);
  p.fillColor(INK).font('Helvetica-Bold').fontSize(11.5).text(clean(s.name || 'No supplier (general)'), L, p.y + 2, { width: half - 10 });
  p.font('Helvetica').fontSize(8.5);
  for (const t of partyLines(s)) p.text(clean(t), L, p.y + 1, { width: half - 10 });
  const sBottom = p.y;

  const fx = L + half; const fw = W - half;
  let fy = sTop;
  for (const [label, value] of [['Supplier bill no.', d.supplierBillNo || '-'], ['Invoice date', dateText(d.date)], ['PO reference', d.poNumber || '-'], ['Goods', d.receipt]]) {
    p.fillColor(MUTED).font('Helvetica').fontSize(8.5).text(label, fx, fy, { width: fw * 0.45 });
    p.fillColor(INK).font('Helvetica-Bold').text(clean(value), fx + fw * 0.45, fy, { width: fw * 0.55, align: 'right' });
    fy = p.y + 3;
  }
  const color = STATUS_COLOR[d.paymentStatus] || MUTED;
  const stampW = 112;
  p.roundedRect(fx + fw - stampW, fy + 4, stampW, 22, 4).lineWidth(1.4).strokeColor(color).stroke();
  p.fillColor(color).font('Helvetica-Bold').fontSize(10).text(d.paymentStatus.toUpperCase(), fx + fw - stampW, fy + 10.5, { width: stampW, align: 'center', lineBreak: false });
  p.x = L; p.y = Math.max(sBottom, fy + 30) + 12;

  // Items with batch / expiry
  k.table([
    { label: '#', width: 20 }, { label: 'Item' }, { label: 'Batch / Expiry', width: 70 }, { label: 'Qty', width: 52, align: 'right' },
    { label: 'Purchase rate', width: 62, align: 'right' }, { label: 'Disc %', width: 36, align: 'right' }, { label: 'Taxable', width: 62, align: 'right' },
    { label: 'GST', width: 58, align: 'right' }, { label: 'Total', width: 66, align: 'right', bold: true },
  ], d.items.map((l) => [
    String(l.sn), `${l.name}${l.brand ? ` (${l.brand})` : ''}${l.sku ? `\nSKU: ${l.sku}` : ''}`, [l.batch, l.expiry && `Exp ${l.expiry}`].filter(Boolean).join('\n') || '-',
    `${num(l.qty)} ${l.unit}`.trim(), amt(l.listRate), l.discPct ? num(l.discPct, 2) : '-', amt(l.taxable), `${amt(l.gst)}\n@ ${num(l.gstRate, 2)}%`, amt(l.total),
  ]), { headFill: THEME.dark, headColor: '#FFFFFF' });

  // Totals
  p.y += 10;
  k.totals([
    ['Gross amount', money(d.totals.gross)],
    d.totals.discount > 0.004 ? ['Less: discount', `- ${money(d.totals.discount)}`] : null,
    ['Taxable value', money(d.totals.taxable)],
    ...gstSplit(d.totals.gst, company.gstType).map(([l, v]) => [l, money(v)]),
    ['Invoice total', money(d.totals.grand), { strong: true, fill: THEME.soft }],
  ]);
  p.fillColor(MUTED).font('Helvetica-Oblique').fontSize(8.5).text(amountInWords(d.totals.grand), L, p.y + 2, { width: W, align: 'right' });
  p.y += 12;

  // Payment details
  k.ensure(90);
  p.fillColor(THEME.accent).font('Helvetica-Bold').fontSize(10).text('Payment details', L, p.y);
  p.y += 4;
  k.table([
    { label: 'Date', width: 80 }, { label: 'Method', width: 90 }, { label: 'Voucher' }, { label: 'Recorded by', width: 120 }, { label: 'Amount', width: 90, align: 'right' },
  ], d.payments.map((x) => [dateText(x.date), `${x.method}${x.atEntry ? ' (at entry)' : ''}`, x.voucher || '-', x.by || '-', amt(x.amount)]), { empty: 'No payments recorded yet.' });
  p.y += 8;
  k.totals([
    ['Amount paid', money(d.totals.paid)],
    d.totals.returned ? ['Returned to supplier', money(d.totals.returned)] : null,
    ['Balance due', money(d.totals.due), { strong: true, color, fill: '#F9FAFB' }],
  ]);

  if (d.notes) {
    k.ensure(36);
    p.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.8).text('NOTES', L, p.y + 4);
    p.fillColor(INK).font('Helvetica').fontSize(8.5).text(clean(d.notes), L, p.y + 1, { width: W * 0.7 });
  }
  k.signatures([`Entered by${d.enteredBy ? `: ${d.enteredBy}` : ''}`, 'Goods received by', 'Authorised Signatory'], { company });
  return k.finish('Purchase Invoice - computer generated.', d.number);
}

export async function xlsx(d, company) {
  const cols = [
    { key: 'sn', header: '#', width: 5 }, { key: 'name', header: 'Item', width: 28 }, { key: 'sku', header: 'SKU', width: 12 }, { key: 'batch', header: 'Batch', width: 11 },
    { key: 'expiry', header: 'Expiry', width: 12 }, { key: 'qty', header: 'Qty', width: 9, numFmt: NUM_FMT.qty }, { key: 'unit', header: 'Unit', width: 7 },
    { key: 'listRate', header: 'Purchase rate', width: 12, numFmt: NUM_FMT.money }, { key: 'discPct', header: 'Disc %', width: 8, numFmt: NUM_FMT.pct },
    { key: 'rate', header: 'Net rate', width: 11, numFmt: '#,##0.00##' },
    { key: 'taxable', header: 'Taxable value', width: 14, numFmt: NUM_FMT.money, formula: (r, c) => `ROUND(${c(6)}${r}*${c(10)}${r},2)` },
    { key: 'gstRate', header: 'GST %', width: 8, numFmt: NUM_FMT.pct },
    { key: 'gst', header: 'GST', width: 11, numFmt: NUM_FMT.money, formula: (r, c) => `ROUND(${c(11)}${r}*${c(12)}${r}/100,2)` },
    { key: 'total', header: 'Total', width: 14, numFmt: NUM_FMT.money, formula: (r, c) => `${c(11)}${r}+${c(13)}${r}` },
  ];
  const x = createWorkbook({ company, title: 'Purchase Invoice', number: d.number, theme: THEME, columns: cols });
  const s = d.supplier;
  x.details(
    [['Supplier', s.name || 'No supplier (general)'], ['Address', partyLines(s).join(', ')], ['Goods', d.receipt]],
    [['Invoice no.', d.number], ['Supplier bill no.', d.supplierBillNo || '-'], ['Invoice date', dateText(d.date)], ['PO reference', d.poNumber || '-'], ['Payment status', d.paymentStatus]],
  );
  const range = x.table(cols, d.items);
  const c = x.letter;
  const at = x.totals([
    ['Taxable value', sumOf(c, 11, range, d.totals.taxable)],
    ['GST', sumOf(c, 13, range, d.totals.gst)],
    ...gstSplit(d.totals.gst, company.gstType).map(([label, v]) => [`  of which ${label}`, v]),
    ['Invoice total', (t) => ({ formula: `${t['Taxable value']}+${t.GST}`, result: d.totals.grand }), { strong: true }],
  ]);
  x.note(`Amount in words: ${amountInWords(d.totals.grand)}`, { italic: true });

  // Payment history on its own sheet; the main sheet's payment summary refers to it.
  const payCols = [
    { key: 'date', header: 'Date', width: 14 }, { key: 'method', header: 'Method', width: 16 }, { key: 'voucher', header: 'Voucher', width: 16 },
    { key: 'by', header: 'Recorded by', width: 22 }, { key: 'amount', header: 'Amount', width: 16, numFmt: NUM_FMT.money },
  ];
  const ps = x.addSheet('Payments', payCols);
  const pr = ps.table(payCols, d.payments.map((p) => ({ ...p, date: dateText(p.date), method: `${p.method}${p.atEntry ? ' (at entry)' : ''}` })));
  const paidCell = ps.totals([['Amount paid', d.payments.length ? sumOf(ps.letter, 5, pr, d.totals.paid) : 0, { strong: true }]])['Amount paid'];
  x.heading('Payment summary');
  x.totals([
    ['Amount paid', { formula: `'Payments'!${paidCell}`, result: d.totals.paid }],
    ['Returned to supplier', d.totals.returned || undefined],
    ['Balance due', (t) => ({ formula: d.paymentStatus === 'Cancelled' ? '0' : `MAX(0,${at['Invoice total']}-${t['Amount paid']}${t['Returned to supplier'] ? `-${t['Returned to supplier']}` : ''})`, result: d.totals.due }), { strong: true }],
    ['Payment status', d.paymentStatus, { fmt: '@' }],
  ]);
  if (d.notes) x.note(`Notes: ${d.notes}`);
  return x.buffer();
}

export default { load, pdf, xlsx };

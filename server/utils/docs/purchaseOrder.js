// Models filled in by populate() below.
import '../../models/Vendor.js';
import '../../models/Product.js';
import '../../models/Brand.js';
import '../../models/User.js';
import Purchase from '../../models/Purchase.js';
import ApiError from '../ApiError.js';
import {
  createPdf, createWorkbook, money, amt, num, dateText, clean, round2, amountInWords, shopLines, partyLines, sumOf, NUM_FMT, INK, MUTED, RULE,
} from './kit.js';

// PURCHASE ORDER - indigo, formal "order to / deliver to" layout with a reference grid, terms and approval signatures.
const THEME = { accent: '#4338CA', soft: '#EEF2FF', dark: '#312E81' };

export const PO_STATUS_LABEL = {
  draft: 'Draft', approved: 'Pending', ordered: 'Pending', partially_invoiced: 'Partially Received', partially_received: 'Partially Received',
  invoiced: 'Completed', received: 'Completed', cancelled: 'Cancelled',
};

export async function load(id) {
  const po = await Purchase.findById(id).populate('vendor').populate('items.product', 'name sku barcode hsn')
    .populate('items.brand', 'name').populate('orderedBy', 'name').populate('approvedBy', 'name').lean();
  if (!po) throw new ApiError(404, 'Purchase order not found.');
  const items = po.items.map((l, i) => {
    const taxable = l.taxableAmount ?? round2(l.quantity * l.unitPrice);
    const listRate = l.listPrice ?? l.unitPrice;
    return {
      sn: i + 1, name: l.product?.name || 'Item', sku: l.product?.sku || '', barcode: l.product?.barcode || '', brand: l.brand?.name || '',
      qty: l.quantity, unit: l.unit || '', listRate, discPct: l.discountPercent || 0, rate: l.unitPrice,
      gross: round2(l.quantity * listRate), taxable, gstRate: l.gstRate || 0, gst: l.taxAmount ?? 0, total: l.totalAmount ?? taxable,
    };
  });
  const gross = round2(items.reduce((t, l) => t + l.gross, 0));
  return {
    type: 'purchase-order', title: 'Purchase Order', number: po.poNumber, date: po.createdAt, deliveryDate: po.expectedDeliveryDate,
    status: PO_STATUS_LABEL[po.status] || po.status, supplier: po.vendor || {}, paymentTerms: po.vendor?.paymentTerms || '',
    supplierBills: po.invoiceNumber || '', items, notes: po.notes || '',
    preparedBy: po.orderedBy?.name || '', approvedBy: po.approvedBy?.name || '', approvedAt: po.approvedAt,
    totals: { gross, discount: round2(gross - (po.subtotal || 0)), taxable: po.subtotal || 0, gst: po.taxAmount || 0, grand: po.grandTotal || 0 },
  };
}

// CGST + SGST (intra-state, half each) or IGST, from Settings > GST type.
export function gstSplit(tax, gstType) {
  if (gstType === 'inter') return [['IGST', round2(tax)]];
  const c = round2(tax / 2);
  return [['CGST', c], ['SGST', round2(tax - c)]];
}

export async function pdf(d, company) {
  const k = createPdf({ title: `${d.title} ${d.number}`, author: company.companyName, theme: THEME, running: `${company.companyName}  |  Purchase Order ${d.number}` });
  const { pdf: p, L, W } = k;
  const top = p.y;

  // Header: logo + shop (left) | "PURCHASE ORDER" + reference grid (right)
  const lw = k.logo(company, L, top, 52);
  p.fillColor(INK).font('Helvetica-Bold').fontSize(15).text(clean(company.companyName), L + lw + 12, top + 2, { width: W * 0.5 - lw - 12 });
  p.font('Helvetica').fontSize(8.3).fillColor(MUTED);
  for (const t of shopLines(company)) p.text(clean(t), { width: W * 0.5 - lw - 12 });
  const leftBottom = p.y;

  const gx = L + W * 0.54; const gw = W * 0.46;
  p.fillColor(THEME.accent).font('Helvetica-Bold').fontSize(20).text('PURCHASE ORDER', gx, top, { width: gw, align: 'right' });
  let gy = top + 30;
  const grid = [['PO Number', d.number], ['Order Date', dateText(d.date)], ['Delivery Date', d.deliveryDate ? dateText(d.deliveryDate) : 'Not specified'], ['Status', d.status]];
  for (const [label, value] of grid) {
    p.rect(gx, gy, gw * 0.42, 16).fill(THEME.soft);
    p.rect(gx, gy, gw, 16).strokeColor(RULE).lineWidth(0.5).stroke();
    p.fillColor(THEME.dark).font('Helvetica-Bold').fontSize(8).text(label.toUpperCase(), gx + 6, gy + 4.5, { width: gw * 0.42 - 8, lineBreak: false });
    p.fillColor(INK).font('Helvetica-Bold').fontSize(9).text(clean(value), gx + gw * 0.42 + 6, gy + 4, { width: gw * 0.58 - 12, align: 'right', lineBreak: false });
    gy += 16;
  }
  p.y = Math.max(leftBottom, gy) + 14;

  // Order to (supplier) | Deliver to (our shop)
  const boxTop = p.y; const bw = (W - 14) / 2;
  const box = (x, heading, name, lines) => {
    p.rect(x, boxTop, bw, 3).fill(THEME.accent);
    p.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.8).text(heading, x + 8, boxTop + 9, { width: bw - 16 });
    p.fillColor(INK).font('Helvetica-Bold').fontSize(11).text(clean(name), x + 8, p.y + 2, { width: bw - 16 });
    p.font('Helvetica').fontSize(8.5).fillColor(INK);
    for (const t of lines) p.text(clean(t), x + 8, p.y + 1, { width: bw - 16 });
    return p.y;
  };
  const s = d.supplier;
  const b1 = box(L, 'ORDER TO (SUPPLIER)', s.name || 'No supplier', [s.companyName && s.companyName !== s.name ? s.companyName : '', s.contactPerson && `Attn: ${s.contactPerson}`, ...partyLines(s)].filter(Boolean));
  const b2 = box(L + bw + 14, 'DELIVER TO', company.companyName, [...shopLines(company).slice(0, 2), d.paymentTerms && `Payment terms: ${d.paymentTerms}`].filter(Boolean));
  const boxBottom = Math.max(b1, b2) + 8;
  p.rect(L, boxTop, bw, boxBottom - boxTop).strokeColor(RULE).lineWidth(0.6).stroke();
  p.rect(L + bw + 14, boxTop, bw, boxBottom - boxTop).strokeColor(RULE).lineWidth(0.6).stroke();
  p.x = L; p.y = boxBottom + 14;

  // Items
  k.table([
    { label: '#', width: 22 }, { label: 'Item description' }, { label: 'Qty', width: 56, align: 'right' }, { label: 'Rate', width: 62, align: 'right' },
    { label: 'Disc %', width: 38, align: 'right' }, { label: 'Taxable', width: 66, align: 'right' }, { label: 'GST %', width: 36, align: 'right' },
    { label: 'GST', width: 54, align: 'right' }, { label: 'Amount', width: 70, align: 'right', bold: true },
  ], d.items.map((l) => [
    String(l.sn), `${l.name}${l.brand ? ` (${l.brand})` : ''}${l.sku ? `\nSKU: ${l.sku}` : ''}`, `${num(l.qty)} ${l.unit}`.trim(), amt(l.listRate),
    l.discPct ? num(l.discPct, 2) : '-', amt(l.taxable), num(l.gstRate, 2), amt(l.gst), amt(l.total),
  ]));

  // Amount in words + terms (left) | totals (right)
  p.y += 10; k.ensure(110);
  const sy = p.y; const lw2 = W * 0.52;
  p.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.8).text('AMOUNT IN WORDS', L, sy, { width: lw2 });
  p.fillColor(INK).font('Helvetica-Oblique').fontSize(9).text(amountInWords(d.totals.grand), L, p.y + 2, { width: lw2 });
  p.moveDown(0.6);
  p.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.8).text('TERMS & CONDITIONS', L, p.y, { width: lw2 });
  p.fillColor(INK).font('Helvetica').fontSize(8);
  [
    `Please quote PO number ${d.number} on your invoice and delivery challan.`,
    d.deliveryDate ? `Goods to be delivered on or before ${dateText(d.deliveryDate)}.` : 'Goods to be delivered as early as possible.',
    'Goods are accepted subject to inspection; rates and quantities as per this order.',
    d.paymentTerms ? `Payment: ${d.paymentTerms} from the date of invoice.` : '',
  ].filter(Boolean).forEach((t, i) => p.text(`${i + 1}. ${clean(t)}`, L, p.y + 1, { width: lw2 }));
  const leftEnd = p.y;
  p.y = sy;
  k.totals([
    ['Gross amount', money(d.totals.gross)],
    d.totals.discount > 0.004 ? ['Less: discount', `- ${money(d.totals.discount)}`] : null,
    ['Taxable value', money(d.totals.taxable)],
    ...gstSplit(d.totals.gst, company.gstType).map(([l, v]) => [l, money(v)]),
    ['Grand total', money(d.totals.grand), { strong: true, fill: THEME.soft }],
  ]);
  p.y = Math.max(p.y, leftEnd) + 8;

  if (d.notes) {
    k.ensure(36);
    p.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.8).text('NOTES', L, p.y);
    p.fillColor(INK).font('Helvetica').fontSize(8.5).text(clean(d.notes), L, p.y + 1, { width: W * 0.7 });
  }
  k.signatures([`Prepared by${d.preparedBy ? `: ${d.preparedBy}` : ''}`, `Approved by${d.approvedBy ? `: ${d.approvedBy}` : ''}`, 'Authorised Signatory'], { company });
  return k.finish('This is a computer-generated Purchase Order.', d.number);
}

export async function xlsx(d, company) {
  const cols = [
    { key: 'sn', header: '#', width: 5 }, { key: 'name', header: 'Item', width: 30 }, { key: 'sku', header: 'SKU', width: 13 }, { key: 'brand', header: 'Brand', width: 13 },
    { key: 'qty', header: 'Qty', width: 9, numFmt: NUM_FMT.qty }, { key: 'unit', header: 'Unit', width: 7 },
    { key: 'listRate', header: 'Rate', width: 11, numFmt: NUM_FMT.money }, { key: 'discPct', header: 'Disc %', width: 8, numFmt: NUM_FMT.pct },
    { key: 'rate', header: 'Net rate', width: 11, numFmt: '#,##0.00##' },
    { key: 'taxable', header: 'Taxable value', width: 14, numFmt: NUM_FMT.money, formula: (r, c) => `ROUND(${c(5)}${r}*${c(9)}${r},2)` },
    { key: 'gstRate', header: 'GST %', width: 8, numFmt: NUM_FMT.pct },
    { key: 'gst', header: 'GST', width: 11, numFmt: NUM_FMT.money, formula: (r, c) => `ROUND(${c(10)}${r}*${c(11)}${r}/100,2)` },
    { key: 'total', header: 'Amount', width: 14, numFmt: NUM_FMT.money, formula: (r, c) => `${c(10)}${r}+${c(12)}${r}` },
  ];
  const x = createWorkbook({ company, title: 'Purchase Order', number: d.number, theme: THEME, columns: cols });
  const s = d.supplier;
  x.details(
    [['Order to', s.name || 'No supplier'], ['Address', partyLines(s).join(', ')], ['Payment terms', d.paymentTerms]],
    [['PO number', d.number], ['Order date', dateText(d.date)], ['Delivery date', d.deliveryDate ? dateText(d.deliveryDate) : 'Not specified'], ['Status', d.status]],
  );
  const range = x.table(cols, d.items);
  const c = x.letter;
  const split = gstSplit(d.totals.gst, company.gstType);
  x.totals([
    ['Taxable value', sumOf(c, 10, range, d.totals.taxable)],
    ['GST', sumOf(c, 12, range, d.totals.gst)],
    ...split.map(([label, v]) => [`  of which ${label}`, v]),
    ['Grand total', (at) => ({ formula: `${at['Taxable value']}+${at.GST}`, result: d.totals.grand }), { strong: true }],
  ]);
  x.note(`Amount in words: ${amountInWords(d.totals.grand)}`, { italic: true });
  if (d.notes) x.note(`Notes: ${d.notes}`);
  x.skip();
  x.note(`Prepared by: ${d.preparedBy || '________________'}        Approved by: ${d.approvedBy || '________________'}        Authorised Signatory (For ${company.companyName}): ________________`);
  return x.buffer();
}

export default { load, pdf, xlsx };

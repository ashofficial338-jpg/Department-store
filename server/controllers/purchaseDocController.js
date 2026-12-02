import Purchase from '../models/Purchase.js';
import PurchaseInvoice from '../models/PurchaseInvoice.js';
import PurchaseReturn from '../models/PurchaseReturn.js';
import ExtraPurchase from '../models/ExtraPurchase.js';
import ExtraPurchaseImport from '../models/ExtraPurchaseImport.js';
import Settings from '../models/Settings.js';
import ApiError from '../utils/ApiError.js';
import catchAsync from '../utils/catchAsync.js';
import { requireId, oneOf } from '../utils/validate.js';
import { invoiceDue } from '../utils/payables.js';
import { buildDocumentPdf, money, num } from '../utils/purchaseDocPdf.js';
import { shopBrand } from '../utils/shopBrand.js';

// GET /purchases/print/:kind/:id - printable A4 PDF of a Purchase Order, Purchase Invoice, Purchase Return or
// Extra Purchase import / record. Shown inline (preview + print); ?download=1 downloads it.

// Status words used on screen and on paper for orders.
export const PO_STATUS_LABEL = {
  draft: 'Draft', approved: 'Pending', ordered: 'Pending', partially_invoiced: 'Partially Received', partially_received: 'Partially Received',
  invoiced: 'Completed', received: 'Completed', cancelled: 'Cancelled',
};
const INVOICE_STATUS_LABEL = { pending_receipt: 'Goods pending', partially_received: 'Partly received', received: 'Received', cancelled: 'Cancelled' };
const RETURN_STATUS_LABEL = { pending_dispatch: 'Pending dispatch', partially_dispatched: 'Partly sent', dispatched: 'Sent back', cancelled: 'Cancelled' };

const LINE_COLUMNS = [
  { key: 'sn', label: '#', width: 22 },
  { key: 'desc', label: 'Item description' },
  { key: 'qty', label: 'Qty', width: 62, align: 'right' },
  { key: 'rate', label: 'Rate', width: 70, align: 'right' },
  { key: 'disc', label: 'Disc %', width: 40, align: 'right' },
  { key: 'gst', label: 'GST %', width: 40, align: 'right' },
  { key: 'amount', label: 'Amount', width: 78, align: 'right' },
];

const supplierParty = (v, heading = 'Supplier') => ({
  heading,
  name: v?.name || 'No supplier (general)',
  lines: [v?.address, v?.phone && `Phone: ${v.phone}`, v?.gstin && `GSTIN: ${v.gstin}`],
});
const lineDesc = (l) => [l.product?.name || l.productName || 'Item', l.brand?.name ? `(${l.brand.name})` : ''].filter(Boolean).join(' ');
const docLines = (items, { qtyKey = 'quantity' } = {}) => items.map((l, i) => ({
  sn: i + 1, desc: lineDesc(l), qty: `${num(l[qtyKey])} ${l.unit || ''}`.trim(), rate: money(l.listPrice ?? l.unitPrice),
  disc: l.discountPercent ? num(l.discountPercent, 2) : '', gst: num(l.gstRate || 0, 2),
  amount: money(l.totalAmount ?? (l[qtyKey] || 0) * (l.unitPrice || 0)),
}));

async function orderDoc(id) {
  const po = await Purchase.findById(id).populate('vendor').populate('items.product', 'name sku').populate('items.brand', 'name').lean();
  if (!po) throw new ApiError(404, 'Purchase order not found.');
  return {
    title: 'Purchase Order', number: po.poNumber, date: po.createdAt, status: PO_STATUS_LABEL[po.status] || po.status,
    party: supplierParty(po.vendor, 'Order to'),
    refs: [['PO number', po.poNumber], ['Order date', new Date(po.createdAt).toLocaleDateString('en-IN')], ['Supplier bill(s)', po.invoiceNumber]],
    columns: LINE_COLUMNS, rows: docLines(po.items),
    totals: [['Subtotal', money(po.subtotal)], ['GST', money(po.taxAmount)], ['Grand total', money(po.grandTotal), true]],
    notes: po.notes, footer: 'Purchase Order - goods are added to stock only when they are invoiced / received.',
  };
}

async function invoiceDocData(id) {
  const inv = await PurchaseInvoice.findById(id).populate('vendor').populate('items.product', 'name sku').populate('items.brand', 'name').lean();
  if (!inv) throw new ApiError(404, 'Purchase invoice not found.');
  const disc = inv.items.reduce((t, l) => t + (l.listPrice ? (l.listPrice - l.unitPrice) * l.quantity : 0), 0);
  return {
    title: 'Purchase Invoice', number: inv.invoiceNumber, date: inv.invoiceDate || inv.createdAt, status: INVOICE_STATUS_LABEL[inv.status] || inv.status,
    party: supplierParty(inv.vendor),
    refs: [['Supplier bill no.', inv.vendorInvoiceNumber], ['PO reference', inv.poNumber], ['Invoice date', new Date(inv.invoiceDate || inv.createdAt).toLocaleDateString('en-IN')]],
    columns: LINE_COLUMNS, rows: docLines(inv.items),
    totals: [
      ['Subtotal', money(inv.subtotal)], ...(disc > 0.004 ? [['Discount (in rates)', money(disc)]] : []), ['GST', money(inv.taxAmount)],
      ['Grand total', money(inv.grandTotal), true],
      ...(inv.returnedAmount ? [['Returned', money(inv.returnedAmount)]] : []),
      ...(inv.amountPaid ? [['Paid', money(inv.amountPaid)]] : []),
      ...(inv.status !== 'cancelled' ? [['Balance due', money(invoiceDue(inv))]] : []),
    ],
    notes: inv.notes,
  };
}

async function returnDoc(id) {
  const ret = await PurchaseReturn.findById(id).populate('vendor').populate('items.product', 'name sku').populate('items.brand', 'name')
    .populate('purchaseInvoice', 'invoiceNumber vendorInvoiceNumber items').lean();
  if (!ret) throw new ApiError(404, 'Purchase return not found.');
  const rows = ret.items.map((l, i) => {
    const il = (ret.purchaseInvoice?.items || []).find((x) => String(x.product) === String(l.product?._id || l.product) && String(x.brand || '') === String(l.brand?._id || l.brand || ''));
    const gst = il?.gstRate || 0;
    return { sn: i + 1, desc: `${lineDesc(l)}${l.reason ? ` - ${l.reason}` : ''}`, qty: `${num(l.quantity)} ${l.unit || ''}`.trim(), rate: money(l.unitPrice), disc: '', gst: num(gst, 2), amount: money(l.quantity * l.unitPrice * (1 + gst / 100)) };
  });
  return {
    title: 'Purchase Return', number: ret.returnNumber, date: ret.createdAt, status: RETURN_STATUS_LABEL[ret.status] || ret.status,
    party: supplierParty(ret.vendor, 'Returned to'),
    refs: [['Return number', ret.returnNumber], ['Against invoice', ret.purchaseInvoice?.invoiceNumber || ret.invoiceNumber], ['Supplier bill no.', ret.purchaseInvoice?.vendorInvoiceNumber]],
    columns: LINE_COLUMNS, rows, totals: [['Return value (incl. GST)', money(ret.totalAmount), true]],
    footer: 'Debit note - the supplier balance is reduced by the return value.',
  };
}

const EXTRA_COLUMNS = [
  { key: 'sn', label: '#', width: 22 }, { key: 'ref', label: 'Ref / date', width: 82 }, { key: 'desc', label: 'Item' },
  { key: 'supplier', label: 'Supplier / bill', width: 92 }, { key: 'qty', label: 'Qty', width: 52, align: 'right' },
  { key: 'rate', label: 'Rate', width: 58, align: 'right' }, { key: 'amount', label: 'Total', width: 66, align: 'right' },
];
const EXTRA_STATUS = { posted: 'Stock updated', incomplete: 'Incomplete - no stock', failed: 'Failed', cancelled: 'Cancelled' };
const extraRows = (recs) => recs.map((r, i) => ({
  sn: i + 1, ref: `${r.refNumber}${r.purchaseDate ? `\n${new Date(r.purchaseDate).toLocaleDateString('en-IN')}` : ''}`,
  desc: `${r.product?.name || r.itemName || r.itemCode || '(no item)'}${r.itemCode && r.product?.name ? ` [${r.itemCode}]` : ''}\n${EXTRA_STATUS[r.status] || r.status}${r.remarks ? ` - ${r.remarks}` : ''}`,
  supplier: [r.supplierName || 'No supplier', r.invoiceNumber].filter(Boolean).join('\n'),
  qty: r.quantity !== undefined && r.quantity !== null ? `${num(r.quantity)} ${r.unit || ''}`.trim() : '',
  rate: money(r.rate), amount: money(r.totalAmount),
}));

async function extraImportDoc(id) {
  const imp = await ExtraPurchaseImport.findById(id).populate('uploadedBy', 'name').lean();
  if (!imp) throw new ApiError(404, 'Import not found.');
  const recs = await ExtraPurchase.find({ import: imp._id }).populate('product', 'name').sort({ rowNumber: 1 }).lean();
  return {
    title: 'Extra Purchase', number: imp.importNumber || 'Preview', date: imp.importedAt || imp.createdAt, status: imp.status === 'imported' ? 'Imported' : imp.status,
    party: { heading: 'Excel upload', name: imp.fileName, lines: [`Uploaded by ${imp.uploadedBy?.name || '-'}`] },
    refs: [['Records', String(imp.totalRecords)], ['Stock updated', String(imp.imported)], ['Incomplete', String(imp.incomplete)], ['Failed', String(imp.failed)]],
    columns: EXTRA_COLUMNS, rows: extraRows(recs), totals: [['Total purchase value', money(imp.totalValue), true]],
    footer: 'Extra Purchase (Excel upload) - kept separate from Purchase Orders.',
  };
}

async function extraRecordDoc(id) {
  const r = await ExtraPurchase.findById(id).populate('product', 'name').lean();
  if (!r) throw new ApiError(404, 'Extra purchase not found.');
  return {
    title: 'Extra Purchase', number: r.refNumber, date: r.purchaseDate || r.createdAt, status: EXTRA_STATUS[r.status] || r.status,
    party: { heading: 'Supplier', name: r.supplierName || 'No supplier (general)', lines: [r.invoiceNumber && `Bill no.: ${r.invoiceNumber}`] },
    refs: [['Item code', r.itemCode], ['Category', r.category], ['Discount %', r.discountPercent ? String(r.discountPercent) : ''], ['GST %', r.gstRate ? String(r.gstRate) : '']],
    columns: EXTRA_COLUMNS, rows: extraRows([r]), totals: [['Total', money(r.totalAmount), true]], notes: r.remarks,
  };
}

const BUILDERS = { order: orderDoc, invoice: invoiceDocData, return: returnDoc, 'extra-import': extraImportDoc, extra: extraRecordDoc };

export const printPurchaseDoc = catchAsync(async (req, res) => {
  const kind = oneOf(req.params.kind, Object.keys(BUILDERS), 'Document type');
  requireId(req.params.id, 'Document');
  const data = await BUILDERS[kind](req.params.id);
  const settings = (await Settings.findOne().lean()) || {};
  const brand = shopBrand(settings);
  data.company = { ...settings, companyName: brand.name, shortName: brand.shortName };
  const pdf = await buildDocumentPdf(data);
  const name = `${data.title}-${data.number || ''}`.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name}.pdf"`);
  res.send(pdf);
});

export default { printPurchaseDoc };

import PurchaseReturn from '../models/PurchaseReturn.js';
import ExtraPurchase from '../models/ExtraPurchase.js';
import ExtraPurchaseImport from '../models/ExtraPurchaseImport.js';
import Settings from '../models/Settings.js';
import ApiError from '../utils/ApiError.js';
import catchAsync from '../utils/catchAsync.js';
import { requireId, oneOf } from '../utils/validate.js';
import { buildDocumentPdf, money, num } from '../utils/purchaseDocPdf.js';
import { shopBrand } from '../utils/shopBrand.js';
import { sendDocument } from '../utils/docs/index.js';
import { PO_STATUS_LABEL } from '../utils/docs/purchaseOrder.js';

export { PO_STATUS_LABEL };

// GET /purchases/print/:kind/:id - printable A4 PDF of a Purchase Order, Purchase Invoice, Purchase Return or
// Extra Purchase import / record. Shown inline (preview + print); ?download=1 downloads it.
// Purchase Orders and Invoices use their own templates (utils/docs) and also export to Excel (?format=xlsx).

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

const BUILDERS = { return: returnDoc, 'extra-import': extraImportDoc, extra: extraRecordDoc };
const TEMPLATES = { order: 'purchase-order', invoice: 'purchase-invoice' };

export const printPurchaseDoc = catchAsync(async (req, res) => {
  const kind = oneOf(req.params.kind, [...Object.keys(TEMPLATES), ...Object.keys(BUILDERS)], 'Document type');
  if (TEMPLATES[kind]) return sendDocument(req, res, TEMPLATES[kind]);
  if (req.query.format && req.query.format !== 'pdf') throw new ApiError(400, 'This document is available as PDF only.');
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

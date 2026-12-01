import mongoose from 'mongoose';
import Purchase from '../models/Purchase.js';
import PurchaseInvoice from '../models/PurchaseInvoice.js';
import PurchaseReturn from '../models/PurchaseReturn.js';
import InventoryTransaction from '../models/InventoryTransaction.js';
import Inventory from '../models/Inventory.js';
import Product from '../models/Product.js';
import Vendor from '../models/Vendor.js';
import Batch from '../models/Batch.js';
import ExtraPurchase from '../models/ExtraPurchase.js';
import ApiError from '../utils/ApiError.js';
import catchAsync from '../utils/catchAsync.js';
import { literalRegex, requireId, oneOf } from '../utils/validate.js';
import { round2 } from '../utils/gstCalculator.js';
import { invoiceDue } from '../utils/payables.js';
import { sendExport, EXPORT_FORMATS } from '../utils/exporters.js';
import { unitMap, productUnits, round } from '../utils/units.js';
import { loadCustomUnits } from './productController.js';
import { PO_STATUS_LABEL } from './purchaseDocController.js';

// Purchase & Stock reports (GET /purchase-reports/:type). Filters: from, to (dates), vendor, product, search.
// ?format=pdf|xlsx|csv downloads the same table. Stock figures come from the stock ledger (every confirmed
// movement), so they always match Inventory:
//   Available = Opening + Purchase inward + Extra additions - Purchase returns - Sales outward - Other out.

const oid = (v) => new mongoose.Types.ObjectId(v);
const istStart = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00.000+05:30`);
const istEnd = (d) => new Date(`${String(d).slice(0, 10)}T23:59:59.999+05:30`);
function range(q) {
  if (!q.from && !q.to) return null;
  return { ...(q.from ? { $gte: istStart(q.from) } : {}), ...(q.to ? { $lte: istEnd(q.to) } : {}) };
}
const STATUS = (s) => String(s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

// Stock-ledger movement types -> the columns of the stock formula. sign: +1 adds to the column, -1 counts an
// outward movement as a positive number in an "out" column.
const BUCKETS = {
  opening_stock: 'opening',
  inward_dc: 'inward', purchase_receipt: 'inward', purchase_cancel: 'inward',
  extra_purchase: 'extra', extra_purchase_cancel: 'extra', stock_transfer_in: 'extra',
  outward_dc: 'returned', purchase_return: 'returned', purchase_return_cancel: 'returned',
  sale: 'sales', sale_return: 'sales',
  damage: 'otherOut', expiry_writeoff: 'otherOut', stock_transfer_out: 'otherOut',
};
const OUT_BUCKETS = new Set(['returned', 'sales', 'otherOut']);
const TYPE_LABEL = {
  opening_stock: 'Opening stock', inward_dc: 'Purchase inward', purchase_receipt: 'Purchase inward', purchase_cancel: 'Purchase cancelled',
  extra_purchase: 'Extra purchase', extra_purchase_cancel: 'Extra purchase cancelled', stock_transfer_in: 'Transfer in',
  outward_dc: 'Purchase return', purchase_return: 'Purchase return', purchase_return_cancel: 'Return cancelled',
  sale: 'Sale', sale_return: 'Sale return / cancel', damage: 'Damage', expiry_writeoff: 'Expiry write-off', stock_transfer_out: 'Transfer out',
  stock_adjustment: 'Stock adjustment',
};
const bucketOf = (type, qty) => (type === 'stock_adjustment' ? (qty >= 0 ? 'extra' : 'otherOut') : BUCKETS[type] || (qty >= 0 ? 'extra' : 'otherOut'));

async function productIds(q) {
  if (q.product) return [oid(requireId(q.product, 'Item'))];
  if (q.search) return Product.find({ $or: [{ name: literalRegex(q.search) }, { sku: literalRegex(q.search) }] }).distinct('_id');
  return null;
}

// ---------- reports ----------

async function ordersReport(q) {
  const f = { };
  const r = range(q); if (r) f.createdAt = r;
  if (q.vendor) f.vendor = oid(requireId(q.vendor, 'Supplier'));
  if (q.product) f['items.product'] = oid(requireId(q.product, 'Item'));
  if (q.search) f.poNumber = literalRegex(q.search);
  const docs = await Purchase.find(f).populate('vendor', 'name').sort({ createdAt: -1 }).limit(5000).lean();
  const live = docs.filter((d) => d.status !== 'cancelled');
  return {
    title: 'Purchase Order Report',
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'number', label: 'PO No.' }, { key: 'supplier', label: 'Supplier', weight: 2 },
      { key: 'kind', label: 'Made on' }, { key: 'status', label: 'Status' }, { key: 'items', label: 'Items', type: 'int' },
      { key: 'total', label: 'Order value', type: 'currency' }, { key: 'invoiced', label: 'Invoiced', type: 'currency' }, { key: 'paid', label: 'Paid', type: 'currency' },
    ],
    rows: docs.map((d) => ({
      id: d._id, date: d.createdAt, number: d.poNumber, supplier: d.vendor?.name || '-', kind: d.entryType === 'entry' ? 'Purchase Entry' : 'Purchase Order',
      status: PO_STATUS_LABEL[d.status] || STATUS(d.status), items: d.items.length, total: d.grandTotal || 0, invoiced: d.invoicedAmount ?? d.grandTotal ?? 0, paid: d.amountPaid || 0,
    })),
    summary: [
      { label: 'Orders (not cancelled)', value: live.length, type: 'int' },
      { label: 'Order value', value: round2(live.reduce((t, d) => t + (d.grandTotal || 0), 0)), type: 'currency' },
    ],
  };
}

async function invoicesReport(q) {
  const f = {};
  const r = range(q); if (r) f.invoiceDate = r;
  if (q.vendor) f.vendor = oid(requireId(q.vendor, 'Supplier'));
  if (q.product) f['items.product'] = oid(requireId(q.product, 'Item'));
  if (q.search) { const rx = literalRegex(q.search); f.$or = [{ invoiceNumber: rx }, { vendorInvoiceNumber: rx }, { poNumber: rx }]; }
  const docs = await PurchaseInvoice.find(f).populate('vendor', 'name').sort({ invoiceDate: -1, createdAt: -1 }).limit(5000).lean();
  const live = docs.filter((d) => d.status !== 'cancelled');
  const sum = (k) => round2(live.reduce((t, d) => t + (k === 'due' ? invoiceDue(d) : d[k] || 0), 0));
  return {
    title: 'Purchase Invoice Report',
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'number', label: 'Invoice No.' }, { key: 'bill', label: 'Supplier bill' }, { key: 'po', label: 'PO No.' },
      { key: 'supplier', label: 'Supplier', weight: 2 }, { key: 'status', label: 'Status' }, { key: 'total', label: 'Total', type: 'currency' },
      { key: 'returned', label: 'Returned', type: 'currency' }, { key: 'paid', label: 'Paid', type: 'currency' }, { key: 'due', label: 'Balance', type: 'currency' },
    ],
    rows: docs.map((d) => ({
      id: d._id, date: d.invoiceDate || d.createdAt, number: d.invoiceNumber, bill: d.vendorInvoiceNumber || '', po: d.poNumber || '', supplier: d.vendor?.name || '-',
      status: d.status === 'received' ? 'Received' : STATUS(d.status), total: d.grandTotal || 0, returned: d.returnedAmount || 0, paid: d.amountPaid || 0,
      due: d.status === 'cancelled' ? 0 : invoiceDue(d),
    })),
    summary: [
      { label: 'Invoices (not cancelled)', value: live.length, type: 'int' }, { label: 'Purchased', value: sum('grandTotal'), type: 'currency' },
      { label: 'Returned', value: sum('returnedAmount'), type: 'currency' }, { label: 'Paid', value: sum('amountPaid'), type: 'currency' }, { label: 'Balance due', value: sum('due'), type: 'currency' },
    ],
  };
}

async function returnsReport(q) {
  const f = {};
  const r = range(q); if (r) f.createdAt = r;
  if (q.vendor) f.vendor = oid(requireId(q.vendor, 'Supplier'));
  if (q.product) f['items.product'] = oid(requireId(q.product, 'Item'));
  if (q.search) { const rx = literalRegex(q.search); f.$or = [{ returnNumber: rx }, { invoiceNumber: rx }]; }
  const docs = await PurchaseReturn.find(f).populate('vendor', 'name').populate('items.product', 'name').sort({ createdAt: -1 }).limit(5000).lean();
  const live = docs.filter((d) => d.status !== 'cancelled');
  return {
    title: 'Purchase Return Report',
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'number', label: 'Return No.' }, { key: 'invoice', label: 'Against invoice' },
      { key: 'supplier', label: 'Supplier', weight: 2 }, { key: 'items', label: 'Items', weight: 2 }, { key: 'status', label: 'Status' }, { key: 'value', label: 'Value', type: 'currency' },
    ],
    rows: docs.map((d) => ({
      id: d._id, date: d.createdAt, number: d.returnNumber, invoice: d.invoiceNumber || '', supplier: d.vendor?.name || '-',
      items: d.items.map((l) => `${l.product?.name || 'Item'} x ${l.quantity}${l.unit ? ` ${l.unit}` : ''}`).join(', '),
      status: { dispatched: 'Sent back', pending_dispatch: 'Pending dispatch', partially_dispatched: 'Partly sent', cancelled: 'Cancelled' }[d.status] || STATUS(d.status),
      value: d.totalAmount || 0,
    })),
    summary: [{ label: 'Returns (not cancelled)', value: live.length, type: 'int' }, { label: 'Return value', value: round2(live.reduce((t, d) => t + (d.totalAmount || 0), 0)), type: 'currency' }],
  };
}

async function movementRows(f, units) {
  const docs = await InventoryTransaction.find(f).populate('product', 'name sku unit sellingUnit baseUnit').sort({ createdAt: -1 }).limit(5000).lean();
  return docs.map((d) => ({
    date: d.createdAt, item: d.product?.name || '-', sku: d.product?.sku || '', type: TYPE_LABEL[d.type] || STATUS(d.type),
    quantity: d.quantity, unit: d.product ? productUnits(d.product, units).baseUnit : '', reference: d.referenceNumber || '', notes: d.notes || '',
  }));
}

async function inwardReport(q, units) {
  const f = { type: { $in: ['inward_dc', 'purchase_receipt', 'extra_purchase', 'opening_stock'] }, quantity: { $gt: 0 } };
  const r = range(q); if (r) f.createdAt = r;
  const ids = await productIds(q); if (ids) f.product = { $in: ids };
  const rows = await movementRows(f, units);
  return {
    title: 'Purchase Inward Report',
    columns: [
      { key: 'date', label: 'Date', type: 'datetime' }, { key: 'item', label: 'Item', weight: 2 }, { key: 'type', label: 'Inward type' },
      { key: 'quantity', label: 'Qty', type: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'reference', label: 'Reference' }, { key: 'notes', label: 'Notes', weight: 2 },
    ],
    rows,
    summary: [{ label: 'Inward movements', value: rows.length, type: 'int' }],
  };
}

async function stockReport(q, units) {
  const ids = await productIds(q);
  const match = ids ? { product: { $in: ids } } : {};
  const [moves, inv] = await Promise.all([
    InventoryTransaction.aggregate([{ $match: match }, { $group: { _id: { p: '$product', t: '$type', s: { $gte: ['$quantity', 0] } }, q: { $sum: '$quantity' } } }]),
    Inventory.aggregate([{ $match: match }, { $group: { _id: '$product', stock: { $sum: '$currentStock' } } }]),
  ]);
  const acc = new Map();
  const get = (id) => { const k = String(id); if (!acc.has(k)) acc.set(k, { opening: 0, inward: 0, extra: 0, returned: 0, sales: 0, otherOut: 0, available: 0 }); return acc.get(k); };
  for (const m of moves) {
    const b = bucketOf(m._id.t, m.q);
    get(m._id.p)[b] += OUT_BUCKETS.has(b) ? -m.q : m.q;
  }
  for (const i of inv) get(i._id).available = i.stock || 0;
  const pids = [...acc.keys()].map(oid);
  const [products, batches] = await Promise.all([
    Product.find({ _id: { $in: pids } }).select('name sku unit sellingUnit baseUnit category').populate('category', 'name').lean(),
    Batch.aggregate([{ $match: { product: { $in: pids } } }, { $sort: { createdAt: -1 } }, { $group: { _id: '$product', rate: { $first: '$purchasePrice' } } }]),
  ]);
  const rate = new Map(batches.map((b) => [String(b._id), b.rate || 0]));
  const rows = products.map((p) => {
    const a = acc.get(String(p._id));
    const r6 = (v) => round(v, 3);
    return {
      id: p._id, item: p.name, sku: p.sku, category: p.category?.name || '', unit: productUnits(p, units).baseUnit,
      opening: r6(a.opening), inward: r6(a.inward), extra: r6(a.extra), returned: r6(a.returned), sales: r6(a.sales), otherOut: r6(a.otherOut),
      available: r6(a.available), value: round2(a.available * (rate.get(String(p._id)) || 0)),
    };
  }).sort((x, y) => x.item.localeCompare(y.item));
  return {
    title: 'Current Stock Report',
    columns: [
      { key: 'item', label: 'Item', weight: 2 }, { key: 'unit', label: 'Unit' }, { key: 'opening', label: 'Opening', type: 'number' },
      { key: 'inward', label: 'Purchase inward', type: 'number' }, { key: 'extra', label: 'Extra additions', type: 'number' },
      { key: 'returned', label: 'Purchase returns', type: 'number' }, { key: 'sales', label: 'Sales outward', type: 'number' },
      { key: 'otherOut', label: 'Other out', type: 'number' }, { key: 'available', label: 'Available', type: 'number' }, { key: 'value', label: 'Value (last cost)', type: 'currency' },
    ],
    rows,
    summary: [{ label: 'Items', value: rows.length, type: 'int' }, { label: 'Stock value (last purchase rate)', value: round2(rows.reduce((t, r) => t + r.value, 0)), type: 'currency' }],
    formula: 'Available = Opening + Purchase inward + Extra additions - Purchase returns - Sales outward - Other out',
  };
}

async function ledgerReport(q, units) {
  if (!q.product) {
    return { title: 'Item-wise Stock Ledger', columns: [{ key: 'msg', label: 'Select an item to see its ledger' }], rows: [], summary: [] };
  }
  const id = oid(requireId(q.product, 'Item'));
  const product = await Product.findById(id).select('name sku unit sellingUnit baseUnit').lean();
  if (!product) throw new ApiError(404, 'Item not found.');
  const r = range(q);
  const openingAgg = r?.$gte
    ? await InventoryTransaction.aggregate([{ $match: { product: id, createdAt: { $lt: r.$gte } } }, { $group: { _id: null, q: { $sum: '$quantity' } } }])
    : [];
  let balance = openingAgg[0]?.q || 0;
  const docs = await InventoryTransaction.find({ product: id, ...(r ? { createdAt: r } : {}) }).sort({ createdAt: 1, _id: 1 }).limit(10000).lean();
  const rows = [{ date: r?.$gte || null, type: 'Opening balance', reference: '', in: null, out: null, balance: round(balance, 3), emphasis: true }];
  for (const d of docs) {
    balance += d.quantity;
    rows.push({ date: d.createdAt, type: TYPE_LABEL[d.type] || STATUS(d.type), reference: d.referenceNumber || '', notes: d.notes || '', in: d.quantity > 0 ? round(d.quantity, 3) : null, out: d.quantity < 0 ? round(-d.quantity, 3) : null, balance: round(balance, 3) });
  }
  const unit = productUnits(product, units).baseUnit;
  return {
    title: `Stock Ledger - ${product.name}`,
    columns: [
      { key: 'date', label: 'Date', type: 'datetime' }, { key: 'type', label: 'Movement' }, { key: 'reference', label: 'Reference' }, { key: 'notes', label: 'Notes', weight: 2 },
      { key: 'in', label: `In (${unit})`, type: 'number' }, { key: 'out', label: `Out (${unit})`, type: 'number' }, { key: 'balance', label: `Balance (${unit})`, type: 'number' },
    ],
    rows,
    summary: [{ label: 'Closing balance', value: round(balance, 3), type: 'number' }],
  };
}

async function supplierReport(q) {
  const f = { status: { $ne: 'cancelled' } };
  const r = range(q);
  if (r) f.invoiceDate = r;
  if (q.vendor) f.vendor = oid(requireId(q.vendor, 'Supplier'));
  if (q.product) f['items.product'] = oid(requireId(q.product, 'Item'));
  const ef = { status: { $in: ['posted', 'incomplete'] } };
  if (r) ef.$or = [{ purchaseDate: r }, { purchaseDate: null, createdAt: r }];
  if (q.vendor) ef.vendor = oid(q.vendor);
  if (q.product) ef.product = oid(q.product);
  const [inv, extra] = await Promise.all([
    PurchaseInvoice.aggregate([{ $match: f }, { $group: {
      _id: '$vendor', invoices: { $sum: 1 }, purchased: { $sum: '$grandTotal' }, returned: { $sum: { $ifNull: ['$returnedAmount', 0] } }, paid: { $sum: { $ifNull: ['$amountPaid', 0] } },
    } }]),
    ExtraPurchase.aggregate([{ $match: ef }, { $group: { _id: { v: '$vendor', n: { $toLower: { $ifNull: ['$supplierName', ''] } } }, name: { $first: '$supplierName' }, count: { $sum: 1 }, value: { $sum: { $ifNull: ['$totalAmount', 0] } } } }]),
  ]);
  const names = new Map((await Vendor.find({ _id: { $in: [...inv.map((i) => i._id), ...extra.map((e) => e._id.v)].filter(Boolean) } }).select('name').lean()).map((v) => [String(v._id), v.name]));
  const rows = new Map();
  const row = (key, supplier) => { if (!rows.has(key)) rows.set(key, { supplier, invoices: 0, purchased: 0, returned: 0, paid: 0, balance: 0, extraCount: 0, extraValue: 0 }); return rows.get(key); };
  for (const i of inv) {
    const x = row(String(i._id), names.get(String(i._id)) || '-');
    Object.assign(x, { invoices: i.invoices, purchased: round2(i.purchased), returned: round2(i.returned), paid: round2(i.paid), balance: round2(i.purchased - i.returned - i.paid) });
  }
  for (const e of extra) {
    const key = e._id.v ? String(e._id.v) : `name:${e._id.n}`;
    const x = row(key, e._id.v ? names.get(String(e._id.v)) || e.name : (e.name || 'No supplier (general)'));
    x.extraCount += e.count; x.extraValue = round2(x.extraValue + e.value);
  }
  const list = [...rows.values()].map((x) => ({ ...x, total: round2(x.purchased - x.returned + x.extraValue) })).sort((a, b) => b.total - a.total);
  return {
    title: 'Supplier-wise Purchase Report',
    columns: [
      { key: 'supplier', label: 'Supplier', weight: 2 }, { key: 'invoices', label: 'Invoices', type: 'int' }, { key: 'purchased', label: 'Purchased', type: 'currency' },
      { key: 'returned', label: 'Returned', type: 'currency' }, { key: 'paid', label: 'Paid', type: 'currency' }, { key: 'balance', label: 'Balance due', type: 'currency' },
      { key: 'extraCount', label: 'Extra purch.', type: 'int' }, { key: 'extraValue', label: 'Extra value', type: 'currency' }, { key: 'total', label: 'Net purchases', type: 'currency' },
    ],
    rows: list,
    summary: [
      { label: 'Suppliers', value: list.length, type: 'int' }, { label: 'Net purchases', value: round2(list.reduce((t, x) => t + x.total, 0)), type: 'currency' },
      { label: 'Balance due', value: round2(list.reduce((t, x) => t + x.balance, 0)), type: 'currency' },
    ],
  };
}

async function extraReport(q) {
  const f = {};
  const r = range(q);
  if (r) f.$or = [{ purchaseDate: r }, { purchaseDate: null, createdAt: r }];
  if (q.vendor) f.vendor = oid(requireId(q.vendor, 'Supplier'));
  if (q.product) f.product = oid(requireId(q.product, 'Item'));
  if (q.search) { const rx = literalRegex(q.search); f.$and = [{ $or: [{ refNumber: rx }, { itemName: rx }, { itemCode: rx }, { supplierName: rx }, { invoiceNumber: rx }] }]; }
  const docs = await ExtraPurchase.find(f).populate('product', 'name').sort({ createdAt: -1 }).limit(5000).lean();
  const live = docs.filter((d) => d.status !== 'cancelled' && d.status !== 'failed');
  return {
    title: 'Extra Purchase Report',
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'item', label: 'Item', weight: 2 }, { key: 'supplier', label: 'Supplier' },
      { key: 'bill', label: 'Bill no.' }, { key: 'qty', label: 'Qty' }, { key: 'rate', label: 'Rate', type: 'currency' }, { key: 'total', label: 'Total', type: 'currency' }, { key: 'status', label: 'Status' },
    ],
    rows: docs.map((d) => ({
      id: d._id, date: d.purchaseDate || d.createdAt, ref: d.refNumber, item: d.product?.name || d.itemName || d.itemCode || '(no item)', supplier: d.supplierName || 'No supplier',
      bill: d.invoiceNumber || '', qty: d.quantity !== null && d.quantity !== undefined ? `${d.quantity} ${d.unit || ''}`.trim() : '', rate: d.rate ?? null, total: d.totalAmount ?? null,
      status: { posted: 'Stock updated', incomplete: 'Incomplete', failed: 'Failed', cancelled: 'Cancelled' }[d.status] || d.status,
    })),
    summary: [
      { label: 'Records', value: live.length, type: 'int' }, { label: 'Stock updated', value: live.filter((d) => d.status === 'posted').length, type: 'int' },
      { label: 'Incomplete', value: live.filter((d) => d.status === 'incomplete').length, type: 'int' }, { label: 'Value', value: round2(live.reduce((t, d) => t + (d.totalAmount || 0), 0)), type: 'currency' },
    ],
  };
}

const REPORTS = { orders: ordersReport, invoices: invoicesReport, returns: returnsReport, inward: inwardReport, stock: stockReport, ledger: ledgerReport, supplier: supplierReport, extra: extraReport };

export const purchaseReport = catchAsync(async (req, res) => {
  const type = oneOf(req.params.type, Object.keys(REPORTS), 'Report');
  const units = unitMap(await loadCustomUnits());
  const ds = await REPORTS[type](req.query, units);
  ds.summary = ds.summary || [];
  ds.filtersText = [
    req.query.from || req.query.to ? `Period: ${req.query.from || 'start'} to ${req.query.to || 'today'}` : 'All dates',
    req.query.search ? `Search: ${req.query.search}` : '',
  ].filter(Boolean).join(' | ');
  if (req.query.format) {
    if (!EXPORT_FORMATS[req.query.format]) throw new ApiError(400, 'Format must be pdf, xlsx or csv.');
    return sendExport(res, req.query.format, ds, ds.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
  }
  res.json({ success: true, data: ds });
});

export default { purchaseReport };

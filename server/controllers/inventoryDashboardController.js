import InventoryTransaction from '../models/InventoryTransaction.js';
import Product from '../models/Product.js';
import catchAsync from '../utils/catchAsync.js';
import { literalRegex } from '../utils/validate.js';
import { round2 } from '../utils/gstCalculator.js';
import { sendExport } from '../utils/exporters.js';
import { buildStockReport } from '../services/stockReport.js';

// Inventory > Stock Overview dashboard. Every figure comes from the same stock-report service as the Low Stock,
// Expiry Management and Stock Reports pages, so the counts always agree with those pages.

const r3 = (v) => Math.round((v + Number.EPSILON) * 1000) / 1000;
function istDayStart(d = new Date()) {
  const ymd = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return new Date(`${ymd}T00:00:00.000+05:30`);
}

// GET /inventory/dashboard
export const stockDashboard = catchAsync(async (req, res) => {
  const [all, reorder, expiry, today, recent] = await Promise.all([
    buildStockReport({ stockType: 'all' }),
    buildStockReport({ stockType: 'reorder', status: 'active' }),
    buildStockReport({ stockType: 'expiry_all', days: 30 }),
    InventoryTransaction.aggregate([
      { $match: { createdAt: { $gte: istDayStart() } } },
      { $group: { _id: { $cond: [{ $gt: ['$quantity', 0] }, 'in', 'out'] }, qty: { $sum: { $abs: '$quantity' } }, count: { $sum: 1 } } },
    ]),
    InventoryTransaction.find().sort({ createdAt: -1, _id: -1 }).limit(8).populate('product', 'name sku baseUnit unit').populate('user', 'name').lean(),
  ]);
  const t = Object.fromEntries(today.map((x) => [x._id, x]));
  const low = reorder.rows.filter((x) => x.currentStock > 0);
  const out = reorder.rows.filter((x) => x.currentStock <= 0);
  const expired = expiry.rows.filter((x) => x.expiryStatus === 'Expired');
  const soon = expiry.rows.filter((x) => x.expiryStatus !== 'Expired');
  res.json({
    success: true,
    data: {
      cards: {
        products: all.rows.length,
        quantity: r3(all.rows.reduce((s, x) => s + Math.max(0, x.currentStock), 0)),
        value: round2(all.rows.reduce((s, x) => s + x.value, 0)),
        lowStock: low.length, outOfStock: out.length,
        reorderValue: round2(reorder.rows.reduce((s, x) => s + x.reorderValue, 0)),
        expiredBatches: expired.length, expiredValue: round2(expired.reduce((s, x) => s + x.value, 0)),
        expiringBatches: soon.length, expiringValue: round2(soon.reduce((s, x) => s + x.value, 0)),
        critical: soon.filter((x) => x.expiryStatus === 'Critical').length,
        todayIn: { qty: r3(t.in?.qty || 0), count: t.in?.count || 0 },
        todayOut: { qty: r3(t.out?.qty || 0), count: t.out?.count || 0 },
      },
      lowStock: [...out, ...low.sort((a, b) => b.shortfall - a.shortfall)].slice(0, 8)
        .map((x) => ({ productId: x.productId, product: x.product, sku: x.sku, currentStock: x.currentStock, reorderLevel: x.reorderLevel, shortfall: x.shortfall, stockStatus: x.stockStatus })),
      expiring: expiry.rows.slice(0, 8)
        .map((x) => ({ id: x.id, product: x.product, sku: x.sku, batchNumber: x.batchNumber, expiryDate: x.expiryDate, daysLeft: x.daysLeft, quantity: x.quantity, unit: x.unit, expiryStatus: x.expiryStatus })),
      recent: recent.map((x) => ({ _id: x._id, createdAt: x.createdAt, product: x.product, quantity: x.quantity, type: x.type, referenceNumber: x.referenceNumber, user: x.user?.name })),
      updatedAt: new Date(),
    },
  });
});

const TYPE_LABEL = {
  inward_dc: 'Inward DC', outward_dc: 'Outward DC', purchase_receipt: 'Purchase Receipt', purchase_return: 'Purchase Return', purchase_cancel: 'Purchase Cancelled',
  sale: 'Sale', sale_return: 'Sales Return / Cancel', stock_adjustment: 'Stock Adjustment', opening_stock: 'Opening Stock', damage: 'Damage',
  expiry_writeoff: 'Expiry Write-off', stock_transfer_in: 'Transfer In', stock_transfer_out: 'Transfer Out', extra_purchase: 'Extra Purchase',
  extra_purchase_cancel: 'Extra Purchase Cancelled', purchase_return_cancel: 'Purchase Return Cancelled',
};

// GET /inventory/ledger/export?format=pdf|xlsx|csv&direction=in|out&search=&from=&to= - stock movements (same filters as the list).
export const exportLedger = catchAsync(async (req, res) => {
  const format = ['pdf', 'xlsx', 'csv'].includes(req.query.format) ? req.query.format : 'xlsx';
  const filter = {};
  if (req.query.direction === 'in') filter.quantity = { $gt: 0 };
  if (req.query.direction === 'out') filter.quantity = { $lt: 0 };
  if (req.query.search) {
    const rx = literalRegex(req.query.search);
    const ids = (await Product.find({ $or: [{ name: rx }, { sku: rx }, { barcode: rx }] }).select('_id').limit(500).lean()).map((p) => p._id);
    filter.$or = [{ product: { $in: ids } }, { referenceNumber: rx }];
  }
  const range = {};
  if (req.query.from && !Number.isNaN(new Date(req.query.from).getTime())) range.$gte = new Date(req.query.from);
  if (req.query.to && !Number.isNaN(new Date(req.query.to).getTime())) range.$lte = new Date(req.query.to);
  if (Object.keys(range).length) filter.createdAt = range;
  const docs = await InventoryTransaction.find(filter).sort({ createdAt: -1 }).limit(20000)
    .populate('product', 'name sku baseUnit unit').populate('user', 'name').lean();
  const label = req.query.direction === 'in' ? 'Inward' : req.query.direction === 'out' ? 'Outward' : 'All';
  const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'any');
  await sendExport(res, format, {
    title: `Stock Movements - ${label}`,
    filtersText: `Direction: ${label}  |  Period: ${fmt(range.$gte)} to ${fmt(range.$lte)}${req.query.search ? `  |  Search: "${String(req.query.search).slice(0, 60)}"` : ''}`,
    columns: [
      { key: 'date', label: 'Date', type: 'datetime' }, { key: 'product', label: 'Product', type: 'text', weight: 2.4 }, { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'type', label: 'Type', type: 'text', weight: 1.4 }, { key: 'quantity', label: 'Qty', type: 'qty' }, { key: 'unit', label: 'Unit', type: 'text', weight: 0.6 },
      { key: 'reference', label: 'Reference', type: 'text', weight: 1.3 }, { key: 'user', label: 'By', type: 'text' }, { key: 'notes', label: 'Notes', type: 'text', weight: 2 },
    ],
    rows: docs.map((d) => ({
      date: d.createdAt, product: d.product?.name || '-', sku: d.product?.sku || '', type: TYPE_LABEL[d.type] || d.type, quantity: d.quantity,
      unit: d.product?.baseUnit || d.product?.unit || '', reference: d.referenceNumber || '', user: d.user?.name || '', notes: d.notes || '',
    })),
    summary: [
      { label: 'Movements', value: docs.length, type: 'int' },
      { label: 'Quantity in', value: r3(docs.filter((d) => d.quantity > 0).reduce((s, d) => s + d.quantity, 0)), type: 'qty' },
      { label: 'Quantity out', value: r3(docs.filter((d) => d.quantity < 0).reduce((s, d) => s - d.quantity, 0)), type: 'qty' },
    ],
    note: docs.length === 20000 ? 'Only the latest 20,000 movements are included. Narrow the dates to see the rest.' : undefined,
  }, `stock-movements-${label.toLowerCase()}-${new Date().toISOString().slice(0, 10)}`);
});

export default { stockDashboard, exportLedger };

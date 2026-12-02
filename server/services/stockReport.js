import mongoose from 'mongoose';
import Inventory from '../models/Inventory.js';
import InventoryTransaction from '../models/InventoryTransaction.js';
import Batch from '../models/Batch.js';
import Category from '../models/Category.js';
import Brand from '../models/Brand.js';
import Store from '../models/Store.js';
import DistributionCenter from '../models/DistributionCenter.js';
import ApiError from '../utils/ApiError.js';
import { searchRegex, number } from '../utils/validate.js';
import { round2 } from '../utils/gstCalculator.js';
import { ACTIVE_STORE_FILTER, ACTIVE_DC_FILTER } from '../utils/storeGuard.js';

// Stock Reports (Inventory > Stock Reports): one dataset per stock type, filtered by category,
// brand, location and product status, shown on screen and exported as PDF / Excel.

// `qty` is the quantity the report is about; `match` narrows Inventory rows once the product is joined.
export const STOCK_TYPES = [
  { key: 'summary', label: 'Stock Summary', description: 'Opening, purchased, sold, returned, damaged and current stock per product, with prices and value', summary: true },
  { key: 'all', label: 'All Stock', description: 'Every stock record with all quantities' },
  { key: 'in_stock', label: 'In Stock', description: 'Current stock above zero', qty: 'currentStock', match: { currentStock: { $gt: 0 } } },
  { key: 'reorder', label: 'Low & Out of Stock', description: 'Every product at or below its minimum stock level (reorder level), including out of stock', qty: 'currentStock', match: { $expr: { $lte: ['$currentStock', '$product.reorderLevel'] } } },
  { key: 'low_stock', label: 'Low Stock', description: 'In stock, but at or below the reorder level', qty: 'currentStock', match: { currentStock: { $gt: 0 }, $expr: { $lte: ['$currentStock', '$product.reorderLevel'] } } },
  { key: 'out_of_stock', label: 'Out of Stock', description: 'No current stock', qty: 'currentStock', match: { currentStock: { $lte: 0 } } },
  { key: 'overstock', label: 'Overstock', description: 'Current stock above the maximum stock level', qty: 'currentStock', match: { $expr: { $gt: ['$currentStock', '$product.maxStock'] } } },
  { key: 'reserved', label: 'Reserved Stock', description: 'Stock held for orders', qty: 'reservedStock', match: { reservedStock: { $gt: 0 } } },
  { key: 'damaged', label: 'Damaged Stock', description: 'Stock written down as damaged', qty: 'damagedStock', match: { damagedStock: { $gt: 0 } } },
  { key: 'returned', label: 'Returned Stock', description: 'Stock returned by customers', qty: 'returnedStock', match: { returnedStock: { $gt: 0 } } },
  { key: 'expiring', label: 'Expiring Soon', description: 'Batches expiring within the chosen number of days', batch: true },
  { key: 'expired', label: 'Expired Stock', description: 'Batches past their expiry date with quantity remaining', batch: true },
  { key: 'expiry_all', label: 'Expired & Expiring', description: 'Expired batches and batches expiring within the chosen days', batch: true },
];
export const PRODUCT_STATUSES = ['active', 'inactive', 'discontinued'];
export const STOCK_STATUSES = { in_stock: 'In Stock', low_stock: 'Low Stock', out_of_stock: 'Out of Stock' };
const MAX_ROWS = 20000;

const COMMON = [
  { key: 'sku', label: 'SKU', type: 'text', weight: 1.3 },
  { key: 'product', label: 'Product', type: 'text', weight: 2.6 },
  { key: 'category', label: 'Category', type: 'text', weight: 1.5 },
  { key: 'brand', label: 'Brand', type: 'text', weight: 1.3 },
];
const col = (key, label, type = 'int') => ({ key, label, type });
const VALUE = col('value', 'Stock Value', 'currency');
const SUMMARY_COLUMNS = [
  { key: 'code', label: 'SKU / Barcode', type: 'text', weight: 1.5 },
  { key: 'product', label: 'Product', type: 'text', weight: 2.4 },
  { key: 'unit', label: 'Unit', type: 'text', weight: 0.6 },
  { key: 'category', label: 'Category', type: 'text', weight: 1.2 },
  { key: 'brand', label: 'Brand', type: 'text', weight: 1.1 },
  col('opening', 'Opening', 'qty'), col('purchased', 'Purchased', 'qty'), col('sold', 'Sold', 'qty'), col('returned', 'Returned', 'qty'),
  col('damaged', 'Damaged', 'qty'), col('adjusted', 'Adjusted', 'qty'), col('currentStock', 'Current', 'qty'), col('availableStock', 'Available', 'qty'),
  { key: 'purchasePrice', label: 'Purchase Price', type: 'currency', weight: 1.1 }, { key: 'sellingPrice', label: 'Selling Price', type: 'currency', weight: 1.1 },
  { key: 'value', label: 'Stock Value', type: 'currency', weight: 1.3 }, col('stockStatus', 'Status', 'text'),
];
const TYPE_COLUMNS = {
  all: [col('currentStock', 'Current'), col('reservedStock', 'Reserved'), col('availableStock', 'Available'), col('damagedStock', 'Damaged'), col('returnedStock', 'Returned'), VALUE, col('stockStatus', 'Status', 'text')],
  in_stock: [col('currentStock', 'Current'), col('reservedStock', 'Reserved'), col('availableStock', 'Available'), col('reorderLevel', 'Reorder Level'), VALUE, col('stockStatus', 'Status', 'text')],
  reorder: [col('currentStock', 'Current Stock', 'qty'), col('reorderLevel', 'Minimum Stock', 'qty'), col('shortfall', 'Shortfall', 'qty'), { key: 'purchasePrice', label: 'Purchase Price', type: 'currency' }, { key: 'reorderValue', label: 'Reorder Value', type: 'currency' }, col('stockStatus', 'Status', 'text')],
  low_stock: [col('currentStock', 'Current Stock', 'qty'), col('reorderLevel', 'Minimum Stock', 'qty'), col('shortfall', 'Shortfall', 'qty'), { key: 'purchasePrice', label: 'Purchase Price', type: 'currency' }, { key: 'reorderValue', label: 'Reorder Value', type: 'currency' }, col('stockStatus', 'Status', 'text')],
  out_of_stock: [col('currentStock', 'Current Stock', 'qty'), col('reorderLevel', 'Minimum Stock', 'qty'), col('shortfall', 'Shortfall', 'qty'), { key: 'purchasePrice', label: 'Purchase Price', type: 'currency' }, { key: 'reorderValue', label: 'Reorder Value', type: 'currency' }, col('stockStatus', 'Status', 'text')],
  overstock: [col('currentStock', 'Current'), col('maxStock', 'Max Stock'), col('excess', 'Excess'), VALUE],
  reserved: [col('currentStock', 'Current'), col('reservedStock', 'Reserved'), col('availableStock', 'Available'), VALUE],
  damaged: [col('damagedStock', 'Damaged'), col('currentStock', 'Current'), VALUE],
  returned: [col('returnedStock', 'Returned'), col('currentStock', 'Current'), VALUE],
  in_transit: [col('inTransitStock', 'In Transit'), col('currentStock', 'Current'), VALUE],
  batch: [col('batchNumber', 'Batch #', 'text'), col('expiryDate', 'Expiry Date', 'date'), col('daysLeft', 'Days Left'), col('quantity', 'Available Qty', 'qty'), col('unit', 'Unit', 'text'), VALUE, col('expiryStatus', 'Status', 'text')],
};

function objectId(value, label) {
  if (!value) return null;
  if (!mongoose.isValidObjectId(value)) throw new ApiError(400, `${label} is invalid.`);
  return new mongoose.Types.ObjectId(String(value));
}

// YYYY-MM-DD in India time.
function dayStart(v, label) {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new ApiError(400, `${label} must be a date (YYYY-MM-DD).`);
  return new Date(`${v}T00:00:00.000+05:30`);
}
function dayEnd(v, label) {
  const d = dayStart(v, label);
  return d ? new Date(d.getTime() + 86400000 - 1) : null;
}
function stockStatusFilter(v) {
  if (!v) return '';
  if (!STOCK_STATUSES[v]) throw new ApiError(400, `Stock status must be one of: ${Object.keys(STOCK_STATUSES).join(', ')}.`);
  return v;
}

export function parseStockReportQuery(query = {}) {
  const stockType = query.stockType || 'all';
  const type = STOCK_TYPES.find((t) => t.key === stockType);
  if (!type) throw new ApiError(400, `Stock type must be one of: ${STOCK_TYPES.map((t) => t.key).join(', ')}.`);
  if (query.from && query.to && String(query.from) > String(query.to)) throw new ApiError(400, 'From date must be on or before To date.');
  if (query.status && !PRODUCT_STATUSES.includes(query.status)) throw new ApiError(400, `Product status must be one of: ${PRODUCT_STATUSES.join(', ')}.`);
  if (query.locationType && !['store', 'dc'].includes(query.locationType)) throw new ApiError(400, 'Location type must be store or dc.');
  return {
    type,
    category: objectId(query.category, 'Category'),
    subcategory: objectId(query.subcategory, 'Subcategory'),
    brand: objectId(query.brand, 'Brand'),
    store: objectId(query.store, 'Store'),
    distributionCenter: objectId(query.distributionCenter, 'Distribution center'),
    locationType: query.locationType || '',
    status: query.status || '',
    search: searchRegex(query.search),
    searchText: typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '',
    days: query.days ? number(query.days, 'Expiry window', { min: 1, max: 3650, integer: true }) : 60,
    from: dayStart(query.from, 'From date'),
    to: dayEnd(query.to, 'To date'),
    fromText: query.from || '', toText: query.to || '',
    stockStatus: stockStatusFilter(query.stockStatus),
    expFrom: dayStart(query.expFrom, 'Expiry from'),
    expTo: dayEnd(query.expTo, 'Expiry to'),
    expFromText: query.expFrom || '', expToText: query.expTo || '',
  };
}

// Location filter on the Inventory / Batch document itself (applied before the product join).
function locationMatch(f) {
  const m = {};
  if (f.store) m.store = f.store;
  if (f.distributionCenter) m.distributionCenter = f.distributionCenter;
  if (f.locationType === 'store') m.store = m.store || { $type: 'objectId' };
  if (f.locationType === 'dc') m.distributionCenter = m.distributionCenter || { $type: 'objectId' };
  return m;
}

// Product-level filters, applied after `product` is joined.
function productMatch(f) {
  const m = {};
  // A category filter matches products filed under it either as category or as subcategory.
  if (f.category) m.$or = [{ 'product.category': f.category }, { 'product.subcategory': f.category }];
  if (f.subcategory) m['product.subcategory'] = f.subcategory;
  if (f.brand) m['product.brand'] = f.brand;
  if (f.status) m['product.status'] = f.status;
  if (f.search) m.$and = [{ $or: [{ 'product.name': f.search }, { 'product.sku': f.search }, { 'product.barcode': f.search }] }];
  return m;
}

const one = (from, localField, as) => [
  { $lookup: { from, localField, foreignField: '_id', as } },
  { $unwind: { path: `$${as}`, preserveNullAndEmptyArrays: true } },
];
const JOINS = [
  ...one('categories', 'product.category', 'category'),
  ...one('brands', 'product.brand', 'brand'),
  ...one('stores', 'store', 'store'),
  ...one('distributioncenters', 'distributionCenter', 'dc'),
];

const base = (d) => ({
  id: String(d._id),
  productId: String(d.product._id),
  sku: d.product.sku,
  product: d.product.name,
  category: d.category?.name || 'Uncategorised',
  brand: d.brand?.name || '-',
  location: d.store?.name || d.dc?.name || '-',
});

function stockStatus(current, product) {
  if (current <= 0) return 'Out of Stock';
  if (current <= (product.reorderLevel ?? 0)) return 'Low Stock';
  if (current > (product.maxStock ?? Infinity)) return 'Overstock';
  return 'In Stock';
}

async function lastCosts(ids) {
  const costs = await Batch.aggregate([{ $match: { product: { $in: ids } } }, { $sort: { createdAt: -1 } }, { $group: { _id: '$product', rate: { $first: '$purchasePrice' } } }]);
  return new Map(costs.map((c) => [String(c._id), c.rate || 0]));
}

// Expiry status of a batch: Expired / Critical (7 days) / Warning (30 days) / OK.
export function expiryStatus(daysLeft) {
  if (daysLeft < 0) return 'Expired';
  if (daysLeft <= 7) return 'Critical';
  if (daysLeft <= 30) return 'Warning';
  return 'OK';
}

async function positionRows(f) {
  const { type } = f;
  // Quantity conditions that only read the Inventory document can run before the product join.
  const { $expr, ...plain } = type.match || {};
  const docs = await Inventory.aggregate([
    { $match: locationMatch(f) },
    // One row per product: its stock rows are added up (single store), as on every other stock screen.
    { $group: { _id: '$product', product: { $first: '$product' }, currentStock: { $sum: '$currentStock' }, reservedStock: { $sum: '$reservedStock' }, damagedStock: { $sum: '$damagedStock' }, returnedStock: { $sum: '$returnedStock' }, inTransitStock: { $sum: '$inTransitStock' } } },
    { $match: plain },
    { $lookup: { from: 'products', localField: 'product', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    { $match: { ...productMatch(f), ...($expr ? { $expr } : {}) } },
    ...JOINS,
    { $sort: { 'product.name': 1, _id: 1 } },
    { $limit: MAX_ROWS + 1 },
  ]);
  const qtyField = type.qty || 'currentStock';
  const cost = await lastCosts(docs.map((d) => d.product._id));
  return docs.map((d) => {
    const price = d.product.purchasePrice || cost.get(String(d.product._id)) || 0;
    const current = d.currentStock || 0;
    const reorderLevel = d.product.reorderLevel ?? 0;
    const maxStock = d.product.maxStock ?? 0;
    return {
      ...base(d),
      currentStock: current,
      reservedStock: d.reservedStock || 0,
      availableStock: Math.max(0, current - (d.reservedStock || 0)),
      damagedStock: d.damagedStock || 0,
      returnedStock: d.returnedStock || 0,
      inTransitStock: d.inTransitStock || 0,
      reorderLevel,
      maxStock,
      shortfall: Math.max(0, reorderLevel - current),
      purchasePrice: price,
      reorderValue: round2(Math.max(0, reorderLevel - current) * price),
      tone: current <= 0 ? 'out' : current <= reorderLevel ? 'low' : undefined,
      excess: Math.max(0, current - maxStock),
      stockStatus: stockStatus(current, d.product),
      qty: d[qtyField] || 0,
      value: round2((d[qtyField] || 0) * price),
    };
  });
}

// ---------- Stock Summary ----------
// Ledger movement -> report column. Quantities are signed as stored (+ in, - out).
const PURCHASE_TYPES = new Set(['purchase_receipt', 'inward_dc', 'extra_purchase', 'stock_transfer_in', 'purchase_cancel', 'extra_purchase_cancel', 'purchase_return', 'outward_dc', 'purchase_return_cancel']);
function bucketOf(t) {
  if (t.type === 'opening_stock') return 'opening';
  if (PURCHASE_TYPES.has(t.type)) return 'purchased'; // net of returns to the supplier / cancellations
  if (t.type === 'sale') return 'sold';
  if (t.type === 'sale_return') return t.ref === 'SalesReturn' ? 'returned' : 'sold'; // a cancelled bill reduces "sold"
  if (t.type === 'damage' || t.type === 'expiry_writeoff') return 'damaged';
  return 'adjusted'; // stock_adjustment, stock_transfer_out
}
// Old "Damage" entries from the earlier Stock Adjustment screen only moved the separate damaged counter, never the
// sellable stock, so they are left out of the stock formula.
const LEGACY_DAMAGE = { type: 'damage', referenceType: 'StockAdjustment', referenceNumber: { $in: [null, ''] } };

// Live stock is the anchor: Closing = live stock - movements after the period; Opening = Closing - movements in the
// period. So every row reconciles: Opening + Purchased - Sold + Returned - Damaged + Adjusted = Current.
async function summaryRows(f) {
  // One row per product: its stock rows are added up (single store - the same total Product Master and Billing use).
  const docs = await Inventory.aggregate([
    { $match: locationMatch(f) },
    { $group: { _id: '$product', product: { $first: '$product' }, currentStock: { $sum: '$currentStock' }, reservedStock: { $sum: '$reservedStock' } } },
    { $lookup: { from: 'products', localField: 'product', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    { $match: productMatch(f) },
    ...JOINS,
    { $sort: { 'product.name': 1, _id: 1 } },
    { $limit: MAX_ROWS + 1 },
  ]);
  const ids = docs.map((d) => d.product._id);
  const after = f.to ? { createdAt: { $gt: f.to } } : null;
  const inPeriod = { ...(f.from || f.to ? { createdAt: { ...(f.from ? { $gte: f.from } : {}), ...(f.to ? { $lte: f.to } : {}) } } : {}) };
  const notLegacy = { $nor: [LEGACY_DAMAGE] };
  const [moves, later, costs] = await Promise.all([
    InventoryTransaction.aggregate([
      { $match: { product: { $in: ids }, ...inPeriod, ...notLegacy } },
      { $group: { _id: { p: '$product', type: '$type', ref: '$referenceType' }, q: { $sum: '$quantity' } } },
    ]),
    after ? InventoryTransaction.aggregate([{ $match: { product: { $in: ids }, ...after, ...notLegacy } }, { $group: { _id: '$product', q: { $sum: '$quantity' } } }]) : [],
    Batch.aggregate([{ $match: { product: { $in: ids } } }, { $sort: { createdAt: -1 } }, { $group: { _id: '$product', rate: { $first: '$purchasePrice' } } }]),
  ]);
  const acc = new Map();
  for (const m of moves) {
    const k = String(m._id.p);
    if (!acc.has(k)) acc.set(k, { opening: 0, purchased: 0, sold: 0, returned: 0, damaged: 0, adjusted: 0 });
    acc.get(k)[bucketOf({ type: m._id.type, ref: m._id.ref })] += m.q;
  }
  const laterQ = new Map(later.map((x) => [String(x._id), x.q]));
  const lastCost = new Map(costs.map((c) => [String(c._id), c.rate || 0]));
  const r3 = (v) => Math.round((v + Number.EPSILON) * 1000) / 1000;
  const rows = docs.map((d) => {
    const a = acc.get(String(d.product._id)) || { opening: 0, purchased: 0, sold: 0, returned: 0, damaged: 0, adjusted: 0 };
    const live = d.currentStock || 0;
    const closing = r3(live - (laterQ.get(String(d.product._id)) || 0));
    const purchased = r3(a.purchased); const sold = r3(-a.sold); const returned = r3(a.returned);
    const damaged = r3(-a.damaged); let adjusted = r3(a.adjusted);
    let opening = r3(closing - purchased + sold - returned + damaged - adjusted);
    // Stock changed outside the ledger (older data) would show as a negative opening: count it as an adjustment instead.
    if (opening < 0) { adjusted = r3(adjusted + opening); opening = 0; }
    const status = closing <= 0 ? 'Out of Stock' : closing <= (d.product.reorderLevel ?? 0) ? 'Low Stock' : 'In Stock';
    const purchasePrice = d.product.purchasePrice || lastCost.get(String(d.product._id)) || 0;
    return {
      ...base(d),
      code: [d.product.sku, d.product.barcode].filter(Boolean).join(' / '), barcode: d.product.barcode || '',
      unit: d.product.baseUnit || d.product.unit || '',
      opening, purchased, sold, returned, damaged, adjusted, currentStock: closing,
      availableStock: r3(Math.max(0, live - (d.reservedStock || 0))), reorderLevel: d.product.reorderLevel ?? 0,
      purchasePrice, sellingPrice: d.product.sellingPrice || 0, value: round2(Math.max(0, closing) * purchasePrice),
      stockStatus: status, tone: status === 'Out of Stock' ? 'out' : status === 'Low Stock' ? 'low' : undefined, qty: closing,
    };
  });
  const want = f.stockStatus ? STOCK_STATUSES[f.stockStatus] : null;
  return want ? rows.filter((r) => r.stockStatus === want) : rows;
}

async function batchRows(f) {
  const now = new Date();
  const until = new Date(now.getTime() + f.days * 86400000);
  let expiryDate = f.type.key === 'expired' ? { $lt: now } : f.type.key === 'expiry_all' ? { $lte: until } : { $gte: now, $lte: until };
  // A chosen expiry-date range replaces the day window.
  if (f.expFrom || f.expTo) {
    expiryDate = { ...(f.expFrom ? { $gte: f.expFrom } : {}), ...(f.expTo ? { $lte: f.expTo } : {}) };
    if (f.type.key === 'expired') expiryDate.$lt = now;
    if (f.type.key === 'expiring') expiryDate.$gte = f.expFrom && f.expFrom > now ? f.expFrom : now;
  }
  const docs = await Batch.aggregate([
    { $match: { ...locationMatch(f), expiryDate, availableQuantity: { $gt: 0 } } },
    { $lookup: { from: 'products', localField: 'product', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    { $match: productMatch(f) },
    ...JOINS,
    { $sort: { expiryDate: 1, _id: 1 } },
    { $limit: MAX_ROWS + 1 },
  ]);
  return docs.map((d) => {
    const daysLeft = Math.ceil((new Date(d.expiryDate) - now) / 86400000);
    const status = expiryStatus(daysLeft);
    return {
      ...base(d),
      id: String(d._id),
      batchNumber: d.batchNumber,
      expiryDate: d.expiryDate,
      daysLeft,
      quantity: d.availableQuantity,
      unit: d.product.baseUnit || d.product.unit || '',
      qty: d.availableQuantity,
      value: round2(d.availableQuantity * (d.purchasePrice || d.product.purchasePrice || 0)),
      expiryStatus: status,
      tone: status === 'Expired' || status === 'Critical' ? 'out' : status === 'Warning' ? 'low' : undefined,
    };
  });
}

async function describeFilters(f) {
  const name = async (Model, id) => (id ? (await Model.findById(id).select('name').lean())?.name || 'Unknown' : null);
  const [category, subcategory, brand] = await Promise.all([
    name(Category, f.category), name(Category, f.subcategory), name(Brand, f.brand),
  ]);
  return [
    `Stock type: ${f.type.label}`,
    ['expiring', 'expiry_all'].includes(f.type.key) && !(f.expFrom || f.expTo) ? `Expiring within: ${f.days} days` : null,
    f.type.batch && (f.expFrom || f.expTo) ? `Expiry date: ${f.expFromText || 'any'} to ${f.expToText || 'any'}` : null,
    `Category: ${category || 'All'}`,
    subcategory ? `Subcategory: ${subcategory}` : null,
    `Brand: ${brand || 'All'}`,
    f.status ? `Product status: ${f.status}` : null,
    f.type.summary && (f.fromText || f.toText) ? `Period: ${f.fromText || 'start'} to ${f.toText || 'today'}` : null,
    f.stockStatus ? `Stock status: ${STOCK_STATUSES[f.stockStatus]}` : null,
    f.searchText ? `Search: "${f.searchText}"` : null,
  ].filter(Boolean).join('  |  ');
}

const REORDER_TYPES = new Set(['reorder', 'low_stock', 'out_of_stock']);
function summaryCards(f, rows, { quantity, value, qtyLabel }) {
  const count = (k, v) => rows.filter((r) => r[k] === v).length;
  const products = new Set(rows.map((r) => r.productId)).size;
  if (REORDER_TYPES.has(f.type.key)) {
    return [
      { key: 'products', label: 'Products to reorder', value: products, type: 'int' },
      { key: 'low', label: 'Low stock', value: rows.filter((r) => r.currentStock > 0).length, type: 'int' },
      { key: 'out', label: 'Out of stock', value: rows.filter((r) => r.currentStock <= 0).length, type: 'int' },
      { key: 'shortfall', label: 'Total shortfall (qty)', value: Math.round(rows.reduce((t, r) => t + r.shortfall, 0) * 1000) / 1000, type: 'qty' },
      { key: 'reorderValue', label: 'Reorder value (at cost)', value: round2(rows.reduce((t, r) => t + r.reorderValue, 0)), type: 'currency' },
    ];
  }
  if (f.type.batch) {
    return [
      { key: 'records', label: 'Batches', value: rows.length, type: 'int' },
      { key: 'products', label: 'Products', value: products, type: 'int' },
      { key: 'expired', label: 'Expired batches', value: count('expiryStatus', 'Expired'), type: 'int' },
      { key: 'critical', label: 'Expiring within 7 days', value: count('expiryStatus', 'Critical'), type: 'int' },
      { key: 'quantity', label: 'Available quantity', value: Math.round(quantity * 1000) / 1000, type: 'qty' },
      { key: 'value', label: 'Stock value at risk', value, type: 'currency' },
    ];
  }
  return [
    { key: 'records', label: 'Products', value: rows.length, type: 'int' },
    { key: 'products', label: 'Products', value: products, type: 'int' },
    { key: 'quantity', label: qtyLabel, value: quantity, type: 'qty' },
    { key: 'value', label: 'Stock value (at cost)', value, type: 'currency' },
  ].slice(1);
}

// Builds the full report: { title, columns, rows, summary, filtersText } (the shape utils/exporters.js renders).
export async function buildStockReport(query) {
  const f = parseStockReportQuery(query);
  if (f.type.summary) return buildSummaryReport(f);
  let rows = await (f.type.batch ? batchRows(f) : positionRows(f));
  const truncated = rows.length > MAX_ROWS;
  if (truncated) rows = rows.slice(0, MAX_ROWS);

  const quantity = rows.reduce((t, r) => t + r.qty, 0);
  const value = round2(rows.reduce((t, r) => t + r.value, 0));
  const qtyLabel = f.type.batch ? 'Total quantity' : `Total ${f.type.qty && f.type.qty !== 'currentStock' ? f.type.label.toLowerCase() : 'current stock'}`;
  return {
    stockType: f.type.key,
    title: `Stock Report - ${f.type.label}`,
    columns: [...COMMON, ...(TYPE_COLUMNS[f.type.batch ? 'batch' : f.type.key])],
    rows,
    summary: summaryCards(f, rows, { quantity, value, qtyLabel }),
    totalsRow: f.type.batch ? { label: 'Total', keys: ['quantity', 'value'] } : REORDER_TYPES.has(f.type.key) ? { label: 'Total', keys: ['shortfall', 'reorderValue'] } : undefined,
    filtersText: await describeFilters(f),
    note: truncated ? `Only the first ${MAX_ROWS} records are included. Narrow the filters to see the rest.` : undefined,
  };
}

async function buildSummaryReport(f) {
  let rows = await summaryRows(f);
  const truncated = rows.length > MAX_ROWS;
  if (truncated) rows = rows.slice(0, MAX_ROWS);
  const count = (s) => rows.filter((r) => r.stockStatus === s).length;
  return {
    stockType: f.type.key,
    title: `Stock Report - ${f.type.label}${f.toText ? ` (closing ${f.toText})` : ''}`,
    columns: SUMMARY_COLUMNS,
    rows,
    summary: [
      { key: 'products', label: 'Total products', value: rows.length, type: 'int' },
      { key: 'quantity', label: 'Total stock quantity', value: Math.round(rows.reduce((t, r) => t + Math.max(0, r.currentStock), 0) * 1000) / 1000, type: 'qty' },
      { key: 'value', label: 'Total stock value (at purchase price)', value: round2(rows.reduce((t, r) => t + r.value, 0)), type: 'currency' },
      { key: 'low', label: 'Low stock', value: count('Low Stock'), type: 'int' },
      { key: 'out', label: 'Out of stock', value: count('Out of Stock'), type: 'int' },
    ],
    totalsRow: { label: 'Total', keys: ['opening', 'purchased', 'sold', 'returned', 'damaged', 'adjusted', 'currentStock', 'availableStock', 'value'] },
    formula: 'Current = Opening + Purchased - Sold + Returned - Damaged + Adjusted.  Purchased is net of returns to suppliers; Adjusted includes stock corrections; Stock Value = Current x Purchase Price.',
    filtersText: await describeFilters(f),
    note: truncated ? `Only the first ${MAX_ROWS} records are included. Narrow the filters to see the rest.` : undefined,
  };
}

export async function stockReportOptions() {
  const [categories, brands, stores, distributionCenters] = await Promise.all([
    Category.find().select('name parent').sort({ name: 1 }).lean(),
    Brand.find().select('name').sort({ name: 1 }).lean(),
    Store.find(ACTIVE_STORE_FILTER).select('name code').sort({ name: 1 }).lean(),
    DistributionCenter.find(ACTIVE_DC_FILTER).select('name code').sort({ name: 1 }).lean(),
  ]);
  return {
    stockTypes: STOCK_TYPES.map(({ key, label, description }) => ({ key, label, description })),
    productStatuses: PRODUCT_STATUSES,
    stockStatuses: Object.entries(STOCK_STATUSES).map(([key, label]) => ({ key, label })),
    categories, brands, stores, distributionCenters,
  };
}

export default { STOCK_TYPES, buildStockReport, stockReportOptions, parseStockReportQuery };

// Alert counts shared by the notification bell and the Stock Overview cards - the same rules as the Low Stock and
// Expiry Management pages: active products, one stock figure per product; batches with quantity left.
export async function stockAlertCounts({ expiringDays = 30 } = {}) {
  const now = new Date();
  const [levels, batches] = await Promise.all([
    Inventory.aggregate([
      { $group: { _id: '$product', currentStock: { $sum: '$currentStock' } } },
      { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'p' } },
      { $unwind: '$p' },
      { $match: { 'p.status': 'active', $expr: { $lte: ['$currentStock', '$p.reorderLevel'] } } },
      { $group: { _id: { $cond: [{ $lte: ['$currentStock', 0] }, 'out', 'low'] }, n: { $sum: 1 } } },
    ]),
    Batch.aggregate([
      { $match: { availableQuantity: { $gt: 0 }, expiryDate: { $lte: new Date(now.getTime() + expiringDays * 86400000) } } },
      { $group: { _id: { $cond: [{ $lt: ['$expiryDate', now] }, 'expired', 'expiring'] }, n: { $sum: 1 } } },
    ]),
  ]);
  const get = (list, k) => list.find((x) => x._id === k)?.n || 0;
  return { lowStock: get(levels, 'low'), outOfStock: get(levels, 'out'), expired: get(batches, 'expired'), expiring: get(batches, 'expiring') };
}

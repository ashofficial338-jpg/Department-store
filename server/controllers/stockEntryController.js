import mongoose from 'mongoose';
import InventoryTransaction from '../models/InventoryTransaction.js';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import catchAsync from '../utils/catchAsync.js';
import recordAudit from '../utils/audit.js';
import { getPagination, buildPaginatedResponse } from '../utils/pagination.js';
import { literalRegex, requireId, oneOf } from '../utils/validate.js';
import { requireFields } from '../utils/fieldRules.js';
import { ENTRY_TYPES, postStockEntry, resolveSupplier, entryTypeOf } from '../services/stockEntry.js';

// Inventory > Stock Entry: manual Opening Stock / Stock Addition / Stock Adjustment / Damaged Stock, and its history.

// "YYYY-MM-DD" -> that day (the current time when it is today, else midday India time). Blank = now.
export function entryDate(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (!m) throw new ApiError(400, 'Entry date must be a date (YYYY-MM-DD).');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  if (String(value) === today) return undefined;
  const d = new Date(`${value}T12:00:00.000+05:30`);
  if (Number.isNaN(d.getTime())) throw new ApiError(400, 'Entry date is not a valid date.');
  if (String(value) > today) throw new ApiError(400, 'Entry date cannot be in the future.');
  return d;
}

// POST /inventory/stock-entry { product, entryType, quantity, unitCost?, supplier? | supplierName?, date?, notes?, requestId? }
export const createStockEntry = catchAsync(async (req, res) => {
  const { product, entryType, quantity, unitCost, supplier, supplierName, date, notes, requestId } = req.body || {};
  requireId(product, 'Product');
  oneOf(entryType, Object.keys(ENTRY_TYPES), 'Entry type');
  if (quantity === undefined || quantity === null || quantity === '') throw new ApiError(400, 'Enter the quantity.');
  if (['adjustment', 'damaged'].includes(entryType)) await requireFields('stockAdjustment', { reason: notes });
  const cost = unitCost === '' || unitCost === null || unitCost === undefined ? undefined : Number(unitCost);
  if (cost !== undefined && !(cost >= 0 && cost <= 1e8)) throw new ApiError(400, 'Purchase price must be a number of zero or more.');
  const rid = requestId ? String(requestId).slice(0, 100) : undefined;
  const result = await postStockEntry({
    product, entryType, quantity: Number(quantity), unitCost: cost, ...(await resolveSupplier({ supplier, supplierName })),
    date: entryDate(date), notes: notes ? String(notes).trim().slice(0, 400) : undefined, requestId: rid ? `se:${rid}` : undefined, user: req.user._id,
  });
  if (!result.duplicate) {
    await recordAudit({ req, action: 'inventory.stock_entry', entity: 'Inventory', entityId: result.inventory?._id, newValue: { product, entryType, quantity, unitCost: cost, notes } });
  }
  res.status(result.duplicate ? 200 : 201).json({
    success: true, duplicate: result.duplicate,
    message: result.duplicate ? 'This entry was already saved - it was not added again.' : `${ENTRY_TYPES[entryType].label} saved.`,
    data: { transaction: result.txn, currentStock: result.inventory?.currentStock },
  });
});

const ENTRY_TXN_TYPES = ['opening_stock', 'stock_adjustment', 'damage', 'expiry_writeoff'];

// GET /inventory/stock-entries?type=opening|addition|adjustment|damaged&search=&from=&to=&page=
export const listStockEntries = catchAsync(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const filter = { type: { $in: ENTRY_TXN_TYPES } };
  const t = req.query.type;
  if (t) {
    oneOf(t, Object.keys(ENTRY_TYPES), 'Entry type');
    if (t === 'opening') filter.type = 'opening_stock';
    if (t === 'damaged') filter.type = { $in: ['damage', 'expiry_writeoff'] };
    if (t === 'addition') Object.assign(filter, { type: 'stock_adjustment', notes: /^Stock Addition/ });
    if (t === 'adjustment') Object.assign(filter, { type: 'stock_adjustment', notes: { $not: /^Stock Addition/ } });
  }
  if (req.query.product) { requireId(req.query.product, 'Product'); filter.product = new mongoose.Types.ObjectId(String(req.query.product)); }
  if (req.query.search) {
    const rx = literalRegex(req.query.search);
    const ids = (await Product.find({ $or: [{ name: rx }, { sku: rx }, { barcode: rx }] }).select('_id').limit(500).lean()).map((p) => p._id);
    filter.$or = [{ product: { $in: ids } }, { referenceNumber: rx }, { supplierName: rx }];
  }
  if (req.query.from || req.query.to) {
    filter.createdAt = {};
    if (req.query.from) filter.createdAt.$gte = new Date(`${req.query.from}T00:00:00.000+05:30`);
    if (req.query.to) filter.createdAt.$lte = new Date(`${req.query.to}T23:59:59.999+05:30`);
  }
  const [docs, total] = await Promise.all([
    InventoryTransaction.find(filter).populate({ path: 'product', select: 'name sku barcode unit baseUnit sellingUnit category', populate: { path: 'category', select: 'name' } })
      .populate('user', 'name').sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    InventoryTransaction.countDocuments(filter),
  ]);
  const rows = docs.map((d) => ({ ...d, entryType: entryTypeOf(d) }));
  res.json({ success: true, ...buildPaginatedResponse({ docs: rows, total, page, limit }) });
});

export default { createStockEntry, listStockEntries };

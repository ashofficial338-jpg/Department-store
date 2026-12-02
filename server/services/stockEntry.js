import mongoose from 'mongoose';
import Inventory from '../models/Inventory.js';
import InventoryTransaction from '../models/InventoryTransaction.js';
import Product from '../models/Product.js';
import Vendor from '../models/Vendor.js';
import ApiError from '../utils/ApiError.js';
import { mainStoreId } from '../utils/storeGuard.js';

// Stock Entry (Inventory > Stock Entry and the Excel stock upload): one place that moves stock for a manual entry.
// Every entry is one stock-ledger row (InventoryTransaction), so Stock Reports, the Stock Ledger and the
// Purchase & Stock reports all see it. Stock never goes below zero.
//
//   opening    -> opening_stock     + qty   Opening Stock
//   addition   -> stock_adjustment  + qty   Stock Addition
//   adjustment -> stock_adjustment  +/- qty Stock Adjustment (count correction; negative reduces)
//   damaged    -> damage            - qty   Damaged Stock (taken out of sellable stock, kept in damagedStock)
export const ENTRY_TYPES = {
  opening: { label: 'Opening Stock', txn: 'opening_stock' },
  addition: { label: 'Stock Addition', txn: 'stock_adjustment' },
  adjustment: { label: 'Stock Adjustment', txn: 'stock_adjustment' },
  damaged: { label: 'Damaged Stock', txn: 'damage' },
};

// Ledger row -> entry type label (for history screens).
export function entryTypeOf(t) {
  if (t.type === 'opening_stock') return 'Opening Stock';
  if (t.type === 'damage') return 'Damaged Stock';
  if (t.type === 'expiry_writeoff') return 'Expiry Write-off';
  if (/^Stock Addition/.test(t.notes || '')) return 'Stock Addition';
  return 'Stock Adjustment';
}

const round3 = (v) => Math.round(v * 1000) / 1000;

// Supplier for an entry: a Vendor id, or a typed name (kept as text; matched to a Vendor when the name is known).
// Stock entries never touch supplier balances - they are not purchases.
export async function resolveSupplier({ supplier, supplierName }) {
  if (supplier) {
    if (!mongoose.isValidObjectId(supplier)) throw new ApiError(400, 'Supplier is not valid.');
    const v = await Vendor.findById(supplier).select('name').lean();
    if (!v) throw new ApiError(400, 'Supplier not found.');
    return { supplier: v._id, supplierName: v.name };
  }
  const name = String(supplierName || '').trim().slice(0, 160);
  if (!name) return {};
  const v = await Vendor.findOne({ name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }).select('name').lean();
  return v ? { supplier: v._id, supplierName: v.name } : { supplierName: name };
}

// Posts one stock entry. quantity is in the product's stock unit (positive; an adjustment may be negative).
// requestId makes it idempotent: posting the same id again returns { duplicate: true } and changes nothing.
export async function postStockEntry({
  product, entryType, quantity, unitCost, supplier, supplierName, date, notes, requestId, user, referenceType = 'StockEntry', referenceId, referenceNumber,
}) {
  const def = ENTRY_TYPES[entryType];
  if (!def) throw new ApiError(400, `Entry type must be one of: ${Object.values(ENTRY_TYPES).map((t) => t.label).join(', ')}.`);
  const qty = round3(Number(quantity));
  if (!Number.isFinite(qty) || qty === 0) throw new ApiError(400, 'Quantity must be a number other than zero.');
  if (entryType !== 'adjustment' && qty < 0) throw new ApiError(400, `${def.label} quantity must be more than zero.`);
  if (Math.abs(qty) > 1e7) throw new ApiError(400, 'Quantity is too large.');
  if (unitCost !== undefined && unitCost !== null && !(Number(unitCost) >= 0)) throw new ApiError(400, 'Purchase price cannot be negative.');
  if (date && date > new Date(Date.now() + 5 * 60000)) throw new ApiError(400, 'Entry date cannot be in the future.');

  const prod = await Product.findById(product).select('name').lean();
  if (!prod) throw new ApiError(404, 'Product not found.');
  if (requestId) {
    const seen = await InventoryTransaction.findOne({ requestId }).lean();
    if (seen) return { txn: seen, duplicate: true };
  }

  const delta = entryType === 'damaged' ? -qty : qty; // change to sellable stock
  const store = await mainStoreId();
  // Claim the entry first (the unique requestId stops a double post), then move the stock.
  let txn;
  try {
    txn = await InventoryTransaction.create({
      product, quantity: delta, type: def.txn,
      ...(delta < 0 ? { source: store, sourceModel: 'Store' } : { destination: store, destinationModel: 'Store' }),
      referenceType, referenceId, referenceNumber,
      notes: [entryType === 'addition' ? 'Stock Addition' : '', notes].filter(Boolean).join(' - ').slice(0, 500) || undefined,
      user, unitCost: unitCost === '' || unitCost === null || unitCost === undefined ? undefined : Number(unitCost),
      supplier, supplierName, requestId: requestId || undefined, ...(date ? { createdAt: date } : {}),
    });
  } catch (err) {
    if (err?.code === 11000 && requestId) return { txn: await InventoryTransaction.findOne({ requestId }).lean(), duplicate: true };
    throw err;
  }
  let inv;
  if (delta < 0) {
    inv = await Inventory.findOneAndUpdate(
      { product, store, currentStock: { $gte: -delta } },
      { $inc: { currentStock: delta, ...(entryType === 'damaged' ? { damagedStock: qty } : {}) } },
      { new: true },
    );
    if (!inv) {
      await InventoryTransaction.deleteOne({ _id: txn._id });
      const have = (await Inventory.findOne({ product, store }).select('currentStock').lean())?.currentStock || 0;
      throw new ApiError(400, `Only ${round3(have)} of ${prod.name} in stock - cannot take out ${round3(-delta)}.`);
    }
  } else {
    inv = await Inventory.findOneAndUpdate(
      { product, store },
      { $inc: { currentStock: delta }, $setOnInsert: { product, store } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  }
  // A purchase price given with new stock becomes the item's latest cost (as Purchase Entry does).
  if (txn.unitCost > 0 && ['opening', 'addition'].includes(entryType)) {
    await Product.updateOne({ _id: product }, { $set: { purchasePrice: txn.unitCost } });
  }
  return { txn: txn.toObject(), inventory: inv, duplicate: false };
}

export default { ENTRY_TYPES, postStockEntry, resolveSupplier, entryTypeOf };

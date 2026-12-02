import crypto from 'node:crypto';
import mongoose from 'mongoose';
import multer from 'multer';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import ExcelImport from '../models/ExcelImport.js';
import ImportRecord from '../models/ImportRecord.js';
import Product from '../models/Product.js';
import Vendor from '../models/Vendor.js';
import Category from '../models/Category.js';
import Inventory from '../models/Inventory.js';
import PurchaseInvoice from '../models/PurchaseInvoice.js';
import Sale from '../models/Sale.js';
import InventoryTransaction from '../models/InventoryTransaction.js';
import ApiError from '../utils/ApiError.js';
import catchAsync from '../utils/catchAsync.js';
import recordAudit from '../utils/audit.js';
import { generateDocNumber } from '../utils/docNumber.js';
import { round2 } from '../utils/gstCalculator.js';
import { getPagination, buildPaginatedResponse } from '../utils/pagination.js';
import { requireId, escapeRegex } from '../utils/validate.js';
import { mainStoreId } from '../utils/storeGuard.js';
import { findOrCreateProduct, cleanName } from '../utils/masters.js';
import { unitMap, normCode, productUnits, compatible, convert, round, unitRate } from '../utils/units.js';
import { can } from '../middleware/auth.js';
import { loadCustomUnits } from './productController.js';
import { applyStockDelta, recordInventoryTransaction } from './inventoryController.js';
import { adoptUnits, prepareEntry, postEntry } from './purchaseEntryController.js';
import { createSimpleBillDoc } from './salesController.js';
import { getShopBrand } from '../utils/shopBrand.js';

// ---------- Excel Import / Export for Purchase, Sale and Stock Entry ----------
// Template -> fill ANY columns (none is mandatory) -> upload -> preview (edit anything, choose / create the item)
// -> Confirm. Rows that hold enough information become real documents through the normal screens' code:
//   Purchase: supplier + item + quantity -> a Purchase Entry (stock in, supplier balance, invoice).
//   Sale:     item + quantity (+ a rate, or a price in Product Master) -> a saved bill (stock out, customer, accounts).
//   Stock:    item + quantity -> a stock entry (opening / add / remove / damage / expiry).
// Everything else is saved as "incomplete" (nothing is rejected) and can be finished later on screen.
// Only values that ARE entered are checked; an unreadable value gives a warning and is left blank.

const F = (key, label, aliases, width, type = 'text') => ({ key, label, aliases, width, type });
const ITEM_CODE = F('itemCode', 'Item Code', ['itemcode', 'code', 'sku', 'barcode', 'productcode'], 14);
const ITEM_NAME = F('itemName', 'Item Name', ['itemname', 'item', 'product', 'productname', 'description', 'name'], 28);
const QTY = F('quantity', 'Quantity', ['quantity', 'qty'], 10, 'qty');
const UNIT = F('unit', 'Unit', ['unit', 'uom', 'units'], 8, 'unit');

export const KINDS = {
  purchase: {
    title: 'Purchase', permissions: ['purchasing'],
    fields: [
      F('date', 'Purchase Date', ['purchasedate', 'date', 'billdate', 'invoicedate'], 14, 'date'),
      F('party', 'Supplier Name', ['suppliername', 'supplier', 'vendor', 'vendorname', 'party'], 24),
      F('billNo', 'Supplier Invoice Number', ['supplierinvoicenumber', 'supplierinvoiceno', 'invoicenumber', 'invoiceno', 'invoice', 'billno', 'billnumber'], 18),
      ITEM_CODE, ITEM_NAME, F('category', 'Category', ['category'], 18), QTY, UNIT,
      F('rate', 'Purchase Rate', ['purchaserate', 'rate', 'price', 'unitprice', 'costprice', 'cost'], 13, 'money'),
      F('discount', 'Discount %', ['discount', 'discountpercent', 'disc', 'discpercent'], 11, 'percent'),
      F('gst', 'GST %', ['gst', 'gstpercent', 'gstrate', 'tax', 'taxpercent'], 8, 'percent'),
      F('total', 'Total Amount', ['totalamount', 'total', 'amount', 'value'], 14, 'money'),
      F('remarks', 'Remarks', ['remarks', 'remark', 'notes', 'note'], 30),
    ],
    help: [
      ['Every column', 'Optional - fill what you have, leave the rest blank.'],
      ['Supplier Name + Item + Quantity', 'Needed to save a row as a purchase (stock in, supplier balance). Other rows are kept as incomplete to finish later.'],
      ['Same supplier + same invoice number + same date', 'Saved together as one purchase with several items.'],
      ['Item Code / Item Name', 'The code is matched first, then the name. A new name can be created as a new item in the preview.'],
      ['Purchase Rate', 'Rate per unit before discount and GST. Blank rate + a Total Amount = the rate is worked out from the total.'],
      ['Discount % / GST %', 'Blank = 0.'],
    ],
  },
  sale: {
    title: 'Sale', permissions: ['pos', 'sales'],
    fields: [
      F('date', 'Bill Date', ['billdate', 'date', 'saledate', 'invoicedate'], 14, 'date'),
      F('billNo', 'Bill No.', ['billno', 'billnumber', 'invoiceno', 'invoicenumber', 'bill', 'invoice'], 14),
      F('party', 'Customer Name', ['customername', 'customer', 'party', 'buyer'], 22),
      F('phone', 'Customer Mobile', ['customermobile', 'mobile', 'phone', 'customerphone', 'mobileno'], 14),
      ITEM_CODE, ITEM_NAME, QTY, UNIT,
      F('rate', 'Rate', ['rate', 'sellingrate', 'price', 'sellingprice', 'unitprice'], 10, 'money'),
      F('discount', 'Discount (Rs)', ['discount', 'discountrs', 'discountamount', 'disc'], 12, 'money'),
      F('payment', 'Payment Mode', ['paymentmode', 'payment', 'mode', 'paidby', 'paymentmethod'], 14),
      F('received', 'Amount Received', ['amountreceived', 'received', 'paid', 'amountpaid'], 15, 'money'),
      F('remarks', 'Remarks', ['remarks', 'remark', 'notes', 'note'], 26),
    ],
    help: [
      ['Every column', 'Optional - fill what you have, leave the rest blank.'],
      ['Item + Quantity', 'Needed to bill a row (stock is taken). Rows that cannot be billed (no item, no price, not enough stock) are kept as incomplete.'],
      ['Bill No.', 'Rows with the same Bill No. become one bill. A blank Bill No. = one bill per row.'],
      ['Rate', 'Price per the item\'s selling unit (e.g. per kg). Blank = the Product Master price.'],
      ['Discount (Rs)', 'Rupees off; the rows of one bill are added up into the bill discount.'],
      ['Payment Mode / Amount Received', 'Cash, UPI, Card or Bank (blank = Cash). Blank amount = fully paid; less = credit on the customer.'],
    ],
  },
  stock: {
    title: 'Stock Entry', permissions: ['inventory'],
    fields: [
      F('date', 'Date', ['date', 'entrydate'], 14, 'date'), ITEM_CODE, ITEM_NAME, QTY, UNIT,
      F('type', 'Entry Type', ['entrytype', 'type', 'adjustmenttype', 'movement'], 14),
      F('remarks', 'Reason / Remarks', ['reasonremarks', 'reason', 'remarks', 'remark', 'notes', 'note'], 30),
    ],
    help: [
      ['Every column', 'Optional - fill what you have, leave the rest blank.'],
      ['Item + Quantity', 'Needed to change stock. Other rows are kept as incomplete.'],
      ['Entry Type', 'Opening, Add, Remove, Damage or Expiry. Blank = Add (or Remove when the quantity is negative).'],
      ['Unit', 'Blank = the item\'s stock unit.'],
    ],
  },
};
const kindOf = (k) => {
  if (!KINDS[k]) throw new ApiError(400, 'Choose purchase, sale or stock.');
  return k;
};
const keysOf = (kind) => KINDS[kind].fields.map((f) => f.key);
const MAX_ROWS = 5000;
const headerKey = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const exactName = (s) => new RegExp(`^${escapeRegex(s)}$`, 'i');
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const PAY_MODES = { cash: 'cash', upi: 'upi', gpay: 'upi', phonepe: 'upi', paytm: 'upi', card: 'card', debitcard: 'card', creditcard: 'card', bank: 'bank_transfer', banktransfer: 'bank_transfer', neft: 'bank_transfer', imps: 'bank_transfer', rtgs: 'bank_transfer', cheque: 'bank_transfer' };
const STOCK_TYPES = { opening: 'opening_stock', openingstock: 'opening_stock', add: 'add', in: 'add', inward: 'add', plus: 'add', addition: 'add', remove: 'remove', out: 'remove', outward: 'remove', minus: 'remove', less: 'remove', reduce: 'remove', damage: 'damage', damaged: 'damage', expiry: 'expiry_writeoff', expired: 'expiry_writeoff' };

// Only the user's own sections: purchase needs purchasing, sale needs pos / sales, stock needs inventory.
export function requireKindPermission(req, kind) {
  const perms = KINDS[kind].permissions;
  if (!perms.some((p) => can(req, p))) throw new ApiError(403, `You do not have access to ${KINDS[kind].title} import.`);
}

export const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => (/\.(xlsx|xls)$/i.test(file.originalname) ? cb(null, true) : cb(new ApiError(400, 'Upload an Excel file (.xlsx or .xls).'))),
}).single('file');

// ---------- reading ----------
function cellText(v, type) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : isoDate(v);
  if (type === 'date' && typeof v === 'number' && v > 20000 && v < 80000) {
    const p = XLSX.SSF.parse_date_code(v);
    return p ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : String(v);
  }
  return String(v).trim();
}

// Rows of the first sheet. Columns are found by header names (any order, common alternatives); without a
// recognisable header row the template's column order is used.
export function readSheet(kind, buffer) {
  let wb;
  try { wb = XLSX.read(buffer, { type: 'buffer', cellDates: true }); } catch { throw new ApiError(400, 'This file could not be read as an Excel workbook.'); }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return [];
  const { fields } = KINDS[kind];
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: true });
  let headerRow = -1; let map = null;
  for (let r = 0; r < Math.min(10, grid.length); r += 1) {
    const m = {};
    (grid[r] || []).forEach((cell, c) => {
      const f = fields.find((x) => x.aliases.includes(headerKey(cell)));
      if (f && m[f.key] === undefined) m[f.key] = c;
    });
    if (Object.keys(m).length >= 2) { headerRow = r; map = m; break; }
  }
  if (!map) map = Object.fromEntries(fields.map((f, i) => [f.key, i]));
  const rows = [];
  for (let r = headerRow + 1; r < grid.length; r += 1) {
    const line = grid[r] || [];
    const values = Object.fromEntries(fields.map((f) => [f.key, map[f.key] === undefined ? '' : cellText(line[map[f.key]], f.type)]));
    if (fields.every((f) => values[f.key] === '')) continue;
    rows.push({ rowNumber: r + 1, values, choice: 'auto' });
    if (rows.length > MAX_ROWS) throw new ApiError(400, `A file can have at most ${MAX_ROWS} rows - split it into smaller files.`);
  }
  return rows;
}

// ---------- understanding one row ----------
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function parseDate(text) {
  const t = String(text).trim();
  let y; let m; let d; let x;
  if ((x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(t))) [, y, m, d] = x.map(Number);
  else if ((x = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(t))) { [, d, m, y] = x.map(Number); if (y < 100) y += 2000; }
  else if ((x = /^(\d{1,2})[\s-]([a-z]{3})[a-z]*[\s-,]+(\d{2,4})$/i.exec(t)) && MONTHS[x[2].toLowerCase()]) { d = Number(x[1]); m = MONTHS[x[2].toLowerCase()]; y = Number(x[3]); if (y < 100) y += 2000; }
  else return null;
  const date = new Date(`${y}-${pad(m)}-${pad(d)}T12:00:00.000+05:30`);
  return Number.isNaN(date.getTime()) || new Date(Date.UTC(y, m - 1, d)).getUTCDate() !== d ? null : date;
}
function parseNumber(text) {
  const t = String(text).replace(/₹|rs\.?|inr|,|\s/gi, '').replace(/%$/, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

export function parseRow(kind, rawValues, units) {
  const { fields } = KINDS[kind];
  const v = Object.fromEntries(fields.map((f) => [f.key, String(rawValues?.[f.key] ?? '').trim()]));
  const warnings = [];
  const p = {};
  for (const f of fields) {
    const t = v[f.key];
    if (!t) continue;
    if (f.type === 'date') {
      const d = parseDate(t);
      if (d) p[f.key] = d; else warnings.push(`${f.label} "${t}" was not understood - left blank.`);
    } else if (['qty', 'money', 'percent'].includes(f.type)) {
      const n = parseNumber(t);
      const negativeOk = f.type === 'qty' && kind === 'stock';
      if (Number.isNaN(n)) warnings.push(`${f.label} "${t}" is not a number - left blank.`);
      else if (n < 0 && !negativeOk) warnings.push(`${f.label} ${n} cannot be negative - left blank.`);
      else if (f.type === 'qty' && n === 0) warnings.push(`${f.label} is 0 - left blank.`);
      else if (f.type === 'percent' && n > 100) warnings.push(`${f.label} ${n} is more than 100 - left blank.`);
      else if (Math.abs(n) > 1e9) warnings.push(`${f.label} ${n} is too large - left blank.`);
      else p[f.key] = n;
    } else if (f.type === 'unit') {
      const code = normCode(t);
      if (units.has(code)) p.unit = code; else { p.unit = t.slice(0, 20); p.unitUnknown = true; warnings.push(`Unit "${t}" is not a known unit.`); }
    } else {
      p[f.key] = cleanName(t, f.key === 'remarks' ? 500 : 120);
    }
  }
  if (kind === 'sale' && p.payment) {
    const mode = PAY_MODES[headerKey(p.payment)];
    if (mode) p.paymentMethod = mode; else warnings.push(`Payment Mode "${p.payment}" is not Cash / UPI / Card / Bank - Cash is used.`);
  }
  if (kind === 'stock') {
    if (p.type) {
      const t = STOCK_TYPES[headerKey(p.type)];
      if (t) p.entryType = t; else warnings.push(`Entry Type "${p.type}" is not Opening / Add / Remove / Damage / Expiry - worked out from the quantity.`);
    }
    if (!p.entryType && p.quantity !== undefined) p.entryType = p.quantity < 0 ? 'remove' : 'add';
    if (p.quantity !== undefined) p.quantity = Math.abs(p.quantity);
  }
  if (kind === 'purchase') {
    const disc = p.discount || 0; const gst = p.gst || 0;
    if (p.rate === undefined && p.total !== undefined && p.quantity > 0) {
      p.rate = round(p.total / (p.quantity * (1 - disc / 100) * (1 + gst / 100)), 4);
      p.rateFromTotal = true;
    }
    if (p.rate !== undefined && p.quantity > 0) p.computedTotal = round2(round2(p.quantity * p.rate * (1 - disc / 100)) * (1 + gst / 100));
    p.value = p.total ?? p.computedTotal;
  }
  if (kind === 'sale' && p.rate !== undefined && p.quantity > 0) p.value = round2(p.quantity * p.rate - (p.discount || 0));
  return { values: v, parsed: p, warnings };
}

async function findProduct(p) {
  if (p.itemCode) {
    const found = await Product.findOne({ $or: [{ sku: exactName(p.itemCode) }, { barcode: p.itemCode }], status: { $ne: 'discontinued' } }).lean();
    if (found) return { product: found, by: 'code' };
  }
  if (p.itemName) {
    const found = await Product.findOne({ name: exactName(p.itemName), status: { $ne: 'discontinued' } }).lean();
    if (found) return { product: found, by: 'name' };
  }
  return { product: null, by: null };
}
const newItemUnits = (unit, units) => (unit && units.has(unit) ? { sellingUnit: unit, baseUnit: unit, purchaseUnit: unit } : {});

// Item for a row: a chosen product id, 'none', or matched by code / name; a purchase / stock row may create the
// item from its name (a sale never creates items - an unknown item cannot be sold from stock).
async function resolveItem(kind, p, choice) {
  if (choice && mongoose.isValidObjectId(choice)) {
    const product = await Product.findById(choice).lean();
    return product ? { product, by: 'chosen', action: 'existing' } : { product: null, action: 'none', missing: true };
  }
  if (choice === 'none') return { product: null, action: 'none' };
  const { product, by } = await findProduct(p);
  if (product) return { product, by, action: 'existing' };
  if (p.itemName && kind !== 'sale') return { product: null, action: 'create' };
  return { product: null, action: 'none' };
}

// Can this row's quantity be moved in stock? (unit converts to the item's stock unit)
function quantityCheck(product, p, units) {
  if (!(p.quantity > 0)) return { ok: false, reason: 'No quantity.' };
  if (p.unitUnknown) return { ok: false, reason: `Unit "${p.unit}" is not known.` };
  const { baseUnit } = productUnits(product, units);
  const unit = p.unit || baseUnit;
  if (!compatible(unit, baseUnit, units, product)) {
    return { ok: false, reason: `${product.name || 'This item'} is stocked in ${units.get(baseUnit)?.short || baseUnit}; ${units.get(unit)?.short || unit} does not convert to it.` };
  }
  return { ok: true, unit, baseUnit, baseQty: convert(p.quantity, unit, baseUnit, units, product) };
}

// Preview of one row: what was read, the item it matched, and whether it will be saved as a real document.
export async function evaluateRow(kind, row, units) {
  const { values, parsed: p, warnings } = parseRow(kind, row.values, units);
  const choice = row.choice || 'auto';
  const item = await resolveItem(kind, p, choice);
  if (item.missing) warnings.push('The chosen item no longer exists.');
  if (!item.product && item.action !== 'create' && p.itemCode && choice === 'auto') warnings.push(`Item Code "${p.itemCode}" was not found.`);
  const probe = item.product || (item.action === 'create' ? { name: p.itemName, ...newItemUnits(p.unit, units) } : null);
  let ready = true; let reason = '';
  const fail = (r) => { if (ready) { ready = false; reason = r; } };
  if (kind === 'purchase' && !p.party) fail('No supplier name.');
  if (!probe) fail(kind === 'sale' && p.itemName ? `Item "${p.itemName}" is not in Product Master - choose the item.` : 'No item (code / name) - choose or enter the item.');
  const q = probe ? quantityCheck(probe, p, units) : null;
  if (q && !q.ok) fail(q.reason);
  if (kind === 'sale' && item.product && p.rate === undefined) {
    const own = unitRate(item.product, p.unit || productUnits(item.product, units).sellingUnit, 'sellingPrice');
    if (own === null && !(item.product.sellingPrice > 0)) fail(`No rate, and ${item.product.name} has no selling price in Product Master.`);
  }
  if (kind === 'sale' && item.product && item.product.status !== 'active') fail(`${item.product.name} is ${item.product.status}.`);
  const rateValue = kind === 'sale' && item.product && p.rate === undefined && p.quantity > 0
    ? (() => { try { const su = productUnits(item.product, units).sellingUnit; return round2(convert(p.quantity, p.unit || su, su, units, item.product) * (item.product.sellingPrice || 0) - (p.discount || 0)); } catch { return null; } })()
    : null;
  return {
    rowNumber: row.rowNumber, values, warnings, choice, ready, reason,
    item: item.product ? { _id: item.product._id, name: item.product.name, sku: item.product.sku, by: item.by } : null,
    action: item.action, baseQty: q?.ok ? q.baseQty : null, baseUnit: q?.baseUnit, productId: item.product?._id || null,
    value: p.value ?? rateValue ?? null, entryType: p.entryType,
  };
}

// Stock that sales / removals in a file would need, checked together (two rows of the same item add up).
async function markShortStock(kind, evaluated) {
  if (kind === 'purchase') return;
  const outward = evaluated.filter((r) => r.ready && r.productId && (kind === 'sale' || ['remove', 'damage', 'expiry_writeoff'].includes(r.entryType)));
  if (!outward.length) return;
  const ids = [...new Set(outward.map((r) => String(r.productId)))];
  const store = await mainStoreId();
  const left = new Map((await Inventory.find({ product: { $in: ids }, store }).select('product currentStock').lean()).map((i) => [String(i.product), i.currentStock || 0]));
  // allocate in row order: rows are served while stock lasts; only the rows that do not fit are held back.
  for (const r of outward) {
    const id = String(r.productId);
    const avail = left.get(id) || 0;
    if (avail + 1e-9 < (r.baseQty || 0)) {
      r.ready = false;
      r.reason = `Not enough stock: ${round(avail, 3)} ${r.baseUnit || ''} left for this row, it needs ${round(r.baseQty || 0, 3)}.`;
    } else {
      left.set(id, round(avail - (r.baseQty || 0), 6));
    }
  }
}

async function evaluateAll(kind, rows, units) {
  const out = [];
  for (const r of rows) out.push(await evaluateRow(kind, r, units));
  await markShortStock(kind, out);
  return out;
}

// ---------- saving ----------
async function findOrCreateCategory(name) {
  if (!name) return undefined;
  const found = await Category.findOne({ name: exactName(name) }).select('_id').lean();
  if (found) return found._id;
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'category';
  let slug = base;
  for (let i = 2; await Category.exists({ slug }); i += 1) slug = `${base}-${i}`;
  try { return (await Category.create({ name, slug }))._id; } catch { return (await Category.findOne({ name: exactName(name) }).select('_id').lean())?._id; }
}

// The row's item, creating it from the name when asked (purchase / stock only).
async function itemFor(req, kind, row, units) {
  const { parsed: p } = parseRow(kind, row.values, units);
  const item = await resolveItem(kind, p, row.choice || 'auto');
  let product = item.product;
  if (!product && item.action === 'create') {
    const { doc, created } = await findOrCreateProduct(p.itemName, req.user._id);
    if (created) {
      const set = { ...newItemUnits(p.unit, units) };
      if (kind === 'purchase' && p.rate) set.purchasePrice = p.rate;
      if (kind === 'purchase' && p.gst) set.gstRate = p.gst;
      const category = await findOrCreateCategory(p.category);
      if (category) set.category = category;
      if (p.itemCode && !(await Product.exists({ sku: p.itemCode.toUpperCase() }))) set.sku = p.itemCode.toUpperCase();
      await Product.updateOne({ _id: doc._id }, { $set: set });
      await recordAudit({ req, action: 'product.create', entity: 'Product', entityId: doc._id, newValue: { name: doc.name, via: `${kind} excel import` } });
    }
    product = await Product.findById(doc._id).lean();
  }
  if (product && p.unit) {
    await adoptUnits([{ product: product._id, unit: p.unit }], units); // a name-only item takes the row's unit
    product = await Product.findById(product._id).lean();
  }
  return { product, parsed: p };
}

async function findOrCreateVendor(req, name) {
  const existing = await Vendor.findOne({ name: exactName(name) });
  if (existing) return existing;
  const v = await Vendor.create({
    name, verificationStatus: 'pending',
    verificationHistory: [{ action: 'registered', toStatus: 'pending', remarks: 'Added from a purchase Excel import', by: req.user._id, at: new Date() }],
  });
  await recordAudit({ req, action: 'vendor.create', entity: 'Vendor', entityId: v._id, newValue: { name, via: 'purchase excel import' } });
  return v;
}

const clientError = (err) => (err?.statusCode && err.statusCode < 500 ? err.message : null);

// Purchase: one group = same supplier + invoice no. + date -> one Purchase Entry.
async function savePurchaseGroup(req, rows, units) {
  const lines = []; const results = new Map();
  const seen = new Map();
  for (const row of rows) {
    const { product, parsed: p } = await itemFor(req, 'purchase', row, units);
    const q = product ? quantityCheck(product, p, units) : { ok: false, reason: 'No item.' };
    if (!q.ok) { results.set(row.rowNumber, { status: 'incomplete', notes: [q.reason], product: product?._id }); continue; }
    const key = `${product._id}|${q.unit}|${p.rate ?? ''}|${p.discount ?? ''}|${p.gst ?? ''}`;
    if (seen.has(key)) { seen.get(key).quantity = round(seen.get(key).quantity + p.quantity, 3); seen.get(key).rows.push(row.rowNumber); continue; }
    if ([...seen.values()].some((l) => String(l.product) === String(product._id))) {
      results.set(row.rowNumber, { status: 'incomplete', notes: ['The same item is on this bill twice with a different unit or rate - correct it, then save.'], product: product._id });
      continue;
    }
    const line = { product: product._id, quantity: p.quantity, unit: q.unit, rate: p.rate ?? 0, discountPercent: p.discount || 0, gstRate: p.gst || 0, rows: [row.rowNumber] };
    seen.set(key, line); lines.push(line);
  }
  if (!lines.length) return results;
  const first = parseRow('purchase', rows[0].values, units).parsed;
  try {
    const vendor = await findOrCreateVendor(req, first.party);
    const prep = await prepareEntry({
      vendor: vendor._id, vendorInvoiceNumber: first.billNo, invoiceDate: first.date,
      notes: [first.remarks, 'Excel import'].filter(Boolean).join(' - '),
      items: lines.map(({ rows: _r, ...l }) => l), // eslint-disable-line no-unused-vars
    });
    const created = await postEntry(req, prep);
    for (const l of lines) for (const n of l.rows) results.set(n, { status: 'done', product: l.product, purchaseInvoice: created.invoice._id, documentNumber: created.invoice.invoiceNumber, totalAmount: null });
    return Object.assign(results, { document: created.invoice });
  } catch (err) {
    const msg = clientError(err);
    for (const l of lines) for (const n of l.rows) results.set(n, msg ? { status: 'incomplete', notes: [msg], product: l.product } : { status: 'failed', notes: [`Failed: ${err.message}`] });
    return results;
  }
}

// Sale: one group = same Bill No. -> one saved bill (all rows, or none - they are then kept as incomplete).
async function saveSaleGroup(req, rows, units, { fileHash, groupKey }) {
  const results = new Map();
  const items = []; const parsedRows = [];
  for (const row of rows) {
    const { parsed: p } = parseRow('sale', row.values, units);
    const item = await resolveItem('sale', p, row.choice || 'auto');
    if (!item.product) { results.set(row.rowNumber, { status: 'incomplete', notes: ['No item - choose the item.'] }); continue; }
    items.push({ product: item.product._id, quantity: p.quantity, unit: p.unit || productUnits(item.product, units).sellingUnit, ...(p.rate !== undefined ? { rate: p.rate } : {}), _row: row.rowNumber });
    parsedRows.push(p);
  }
  if (!items.length) return results;
  const pick = (k) => parsedRows.find((x) => x[k] !== undefined && x[k] !== '')?.[k];
  const receivedRows = parsedRows.filter((x) => x.received !== undefined);
  const body = {
    items: items.map(({ _row, ...i }) => i), // eslint-disable-line no-unused-vars
    paymentMethod: pick('paymentMethod') || 'cash',
    billDiscount: round2(parsedRows.reduce((t, x) => t + (x.discount || 0), 0)) || undefined,
    ...(receivedRows.length ? { amountReceived: round2(receivedRows.reduce((t, x) => t + x.received, 0)) } : {}),
    ...(pick('party') || pick('phone') ? { newCustomer: { name: pick('party'), phone: pick('phone') } } : {}),
    clientRequestId: `xl:${fileHash.slice(0, 24)}:${groupKey}`.slice(0, 100),
  };
  try {
    const { sale, duplicate } = await createSimpleBillDoc(req, body, { billDate: pick('date') });
    for (const it of items) results.set(it._row, { status: 'done', product: it.product, sale: sale._id, documentNumber: sale.invoiceNumber, notes: duplicate ? ['This bill was already imported earlier - not saved again.'] : [] });
    return Object.assign(results, { document: duplicate ? null : sale });
  } catch (err) {
    const msg = clientError(err);
    for (const it of items) results.set(it._row, msg ? { status: 'incomplete', notes: [msg], product: it.product } : { status: 'failed', notes: [`Failed: ${err.message}`] });
    return results;
  }
}

const STOCK_TXN = { opening_stock: 'opening_stock', add: 'stock_adjustment', remove: 'stock_adjustment', damage: 'damage', expiry_writeoff: 'expiry_writeoff' };
const STOCK_LABEL = { opening_stock: 'Opening', add: 'Add', remove: 'Remove', damage: 'Damage', expiry_writeoff: 'Expiry' };

// Stock: each row is its own stock entry (outward never below zero).
async function saveStockRow(req, row, units, importNumber) {
  const { product, parsed: p } = await itemFor(req, 'stock', row, units);
  if (!product) return { status: 'incomplete', notes: ['No item - choose or enter the item.'] };
  const q = quantityCheck(product, p, units);
  if (!q.ok) return { status: 'incomplete', notes: [q.reason], product: product._id };
  const out = ['remove', 'damage', 'expiry_writeoff'].includes(p.entryType);
  const store = await mainStoreId();
  if (out) {
    const inv = await Inventory.findOneAndUpdate({ product: product._id, store, currentStock: { $gte: q.baseQty } }, { $inc: { currentStock: -q.baseQty } }, { new: true });
    if (!inv) {
      const have = (await Inventory.findOne({ product: product._id, store }).select('currentStock').lean())?.currentStock || 0;
      return { status: 'incomplete', notes: [`Not enough stock: only ${round(have, 3)} ${q.baseUnit} of ${product.name} on hand.`], product: product._id };
    }
  } else {
    await applyStockDelta({ product: product._id, delta: q.baseQty });
  }
  const txn = await recordInventoryTransaction({
    product: product._id, quantity: out ? -q.baseQty : q.baseQty, type: STOCK_TXN[p.entryType],
    ...(out ? { source: store, sourceModel: 'Store' } : { destination: store, destinationModel: 'Store' }),
    referenceType: 'StockAdjustment', referenceNumber: importNumber || 'Excel import',
    notes: [STOCK_LABEL[p.entryType], p.remarks, q.unit !== q.baseUnit ? `${p.quantity} ${q.unit}` : ''].filter(Boolean).join(' - '),
    user: req.user._id, ...(p.date ? { createdAt: p.date } : {}),
  });
  return { status: 'done', product: product._id, documentNumber: importNumber || String(txn._id) };
}

const purchaseKey = (p) => [String(p.party || '').toLowerCase(), String(p.billNo || '').toLowerCase(), p.date ? isoDate(p.date) : ''].join('|');
const saleKey = (p, rowNumber) => (p.billNo ? `b:${String(p.billNo).toLowerCase()}` : `r:${rowNumber}`);

// Saves rows (an import confirm, or finishing an incomplete record). Returns per-row results + documents made.
async function saveRows(req, kind, rows, units, { fileHash, importNumber }) {
  const evaluated = await evaluateAll(kind, rows, units);
  const results = new Map(); const documents = [];
  const ready = rows.filter((r) => evaluated.find((e) => e.rowNumber === r.rowNumber)?.ready);
  for (const e of evaluated) if (!e.ready) results.set(e.rowNumber, { status: 'incomplete', notes: [e.reason].filter(Boolean), product: e.productId });
  if (kind === 'stock') {
    for (const r of ready) {
      try { results.set(r.rowNumber, await saveStockRow(req, r, units, importNumber)); } catch (err) {
        results.set(r.rowNumber, clientError(err) ? { status: 'incomplete', notes: [err.message] } : { status: 'failed', notes: [`Failed: ${err.message}`] });
      }
    }
  } else {
    const groups = new Map();
    for (const r of ready) {
      const p = parseRow(kind, r.values, units).parsed;
      const key = kind === 'purchase' ? purchaseKey(p) : saleKey(p, r.rowNumber);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const [key, group] of groups) {
      const res = kind === 'purchase' ? await savePurchaseGroup(req, group, units) : await saveSaleGroup(req, group, units, { fileHash, groupKey: key });
      for (const [n, v] of res) results.set(n, v);
      if (res.document) documents.push(res.document);
    }
  }
  return { evaluated, results, documents };
}

// ---------- endpoints ----------

export const listFields = catchAsync(async (req, res) => {
  const kind = kindOf(req.params.kind);
  requireKindPermission(req, kind);
  res.json({ success: true, data: { kind, title: KINDS[kind].title, fields: KINDS[kind].fields.map(({ key, label, type }) => ({ key, label, type })) } });
});

async function workbook(kind, rows = []) {
  const { fields, help, title } = KINDS[kind];
  const wb = new ExcelJS.Workbook();
  wb.creator = (await getShopBrand()).name;
  const ws = wb.addWorksheet(title);
  ws.columns = fields.map((f) => ({ header: f.label, key: f.key, width: f.width }));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } }; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  const dateCol = fields.findIndex((f) => f.type === 'date') + 1;
  if (dateCol) ws.getColumn(dateCol).numFmt = 'dd-mm-yyyy';
  rows.forEach((r) => ws.addRow(fields.map((f) => r[f.key] ?? null)));
  const listCol = (key, list) => {
    const i = fields.findIndex((f) => f.key === key);
    if (i >= 0) ws.dataValidations.add(`${ws.getColumn(i + 1).letter}2:${ws.getColumn(i + 1).letter}5000`, { type: 'list', allowBlank: true, showErrorMessage: false, formulae: [`"${list}"`] });
  };
  if (kind === 'stock') listCol('type', 'Opening,Add,Remove,Damage,Expiry');
  if (kind === 'sale') listCol('payment', 'Cash,UPI,Card,Bank');
  const h = wb.addWorksheet('How to fill');
  h.columns = [{ header: 'Column', width: 34 }, { header: 'What to enter (ALL columns are optional)', width: 100 }];
  h.getRow(1).font = { bold: true };
  help.forEach((r) => h.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const sendXlsx = (res, buf, name) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(buf);
};

export const downloadTemplate = catchAsync(async (req, res) => {
  const kind = kindOf(req.params.kind);
  requireKindPermission(req, kind);
  sendXlsx(res, await workbook(kind), `${kind}-template.xlsx`);
});

// Export: the section's existing entries in the template's columns (so a sheet can be edited and re-used).
export const exportEntries = catchAsync(async (req, res) => {
  const kind = kindOf(req.params.kind);
  requireKindPermission(req, kind);
  const range = {};
  if (req.query.from) range.$gte = new Date(`${String(req.query.from).slice(0, 10)}T00:00:00.000+05:30`);
  if (req.query.to) range.$lte = new Date(`${String(req.query.to).slice(0, 10)}T23:59:59.999+05:30`);
  const dated = Object.keys(range).length ? range : null;
  const rows = [];
  if (kind === 'purchase') {
    const docs = await PurchaseInvoice.find({ status: { $ne: 'cancelled' }, ...(dated ? { invoiceDate: dated } : {}) })
      .populate('vendor', 'name').populate({ path: 'items.product', select: 'name sku category', populate: { path: 'category', select: 'name' } })
      .sort({ invoiceDate: 1, createdAt: 1 }).limit(20000).lean();
    for (const d of docs) {
      for (const l of d.items) {
        rows.push({
          date: d.invoiceDate || d.createdAt, party: d.vendor?.name || '', billNo: d.vendorInvoiceNumber || d.invoiceNumber,
          itemCode: l.product?.sku || '', itemName: l.product?.name || '', category: l.product?.category?.name || '',
          quantity: l.quantity, unit: l.unit || '', rate: l.listPrice ?? l.unitPrice, discount: l.discountPercent || 0, gst: l.gstRate || 0,
          total: l.totalAmount, remarks: d.invoiceNumber,
        });
      }
    }
  } else if (kind === 'sale') {
    const docs = await Sale.find({ status: { $nin: ['held', 'cancelled'] }, ...(dated ? { createdAt: dated } : {}) })
      .populate('customer', 'name phone').sort({ createdAt: 1 }).limit(20000).lean();
    for (const d of docs) {
      const pay = (d.payments || []).find((x) => x.method !== 'credit')?.method;
      d.items.forEach((l, i) => rows.push({
        date: d.createdAt, billNo: d.invoiceNumber, party: d.customer?.name || '', phone: d.customer?.phone || '',
        itemCode: l.sku || '', itemName: l.productName || '', quantity: l.quantity, unit: l.unit || '', rate: l.unitPrice,
        discount: round2((l.billDiscount || 0) + (l.rateEdited ? 0 : (l.discountAmount || 0) - (l.billDiscount || 0))) || null,
        payment: i === 0 && pay ? { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank' }[pay] : null,
        received: i === 0 ? d.amountPaid : null, remarks: d.status !== 'completed' ? d.status.replace('_', ' ') : null,
      }));
    }
  } else {
    const docs = await InventoryTransaction.find({ type: { $in: ['opening_stock', 'stock_adjustment', 'damage', 'expiry_writeoff'] }, ...(dated ? { createdAt: dated } : {}) })
      .populate('product', 'name sku unit sellingUnit baseUnit').sort({ createdAt: 1 }).limit(20000).lean();
    const units = unitMap(await loadCustomUnits());
    for (const t of docs) {
      const type = t.type === 'opening_stock' ? 'Opening' : t.type === 'damage' ? 'Damage' : t.type === 'expiry_writeoff' ? 'Expiry' : t.quantity < 0 ? 'Remove' : 'Add';
      rows.push({
        date: t.createdAt, itemCode: t.product?.sku || '', itemName: t.product?.name || '', quantity: Math.abs(t.quantity),
        unit: t.product ? productUnits(t.product, units).baseUnit : '', type, remarks: t.notes || '',
      });
    }
  }
  const stamp = new Date().toISOString().slice(0, 10);
  sendXlsx(res, await workbook(kind, rows), `${kind}-export-${stamp}.xlsx`);
});

// Upload -> preview (only the file is stored, for the history).
export const uploadFile = catchAsync(async (req, res) => {
  const kind = kindOf(req.params.kind);
  requireKindPermission(req, kind);
  if (!req.file) throw new ApiError(400, 'Choose an Excel file to upload.');
  const units = unitMap(await loadCustomUnits());
  const rows = readSheet(kind, req.file.buffer);
  const fileHash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  const before = await ExcelImport.findOne({ kind, fileHash, status: 'imported' }).select('importNumber importedAt').lean();
  const imp = await ExcelImport.create({
    kind, fileName: req.file.originalname.slice(0, 200), fileSize: req.file.size, fileHash, file: req.file.buffer,
    status: 'preview', totalRecords: rows.length, uploadedBy: req.user._id,
  });
  res.status(201).json({
    success: true,
    data: {
      importId: imp._id, fileName: imp.fileName, rows: await evaluateAll(kind, rows, units),
      ...(before ? { alreadyImported: `This same file was already imported (${before.importNumber}).${kind === 'sale' ? ' Its bills will not be saved twice.' : ' Importing it again adds the entries again.'}` } : {}),
    },
  });
});

// Re-check edited preview rows (nothing saved).
export const checkRows = catchAsync(async (req, res) => {
  const kind = kindOf(req.params.kind);
  requireKindPermission(req, kind);
  const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, MAX_ROWS) : [];
  res.json({ success: true, data: await evaluateAll(kind, rows, unitMap(await loadCustomUnits())) });
});

// Confirm: save every row - real documents where possible, the rest as incomplete.
export const confirmImport = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Import');
  const found = await ExcelImport.findById(req.params.id).select('kind status uploadedBy fileHash fileName').lean();
  if (!found) throw new ApiError(404, 'Upload not found - upload the file again.');
  requireKindPermission(req, found.kind);
  const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, MAX_ROWS) : null;
  if (!rows) throw new ApiError(400, 'Nothing to import.');
  const imp = await ExcelImport.findOneAndUpdate({ _id: found._id, status: 'preview', uploadedBy: req.user._id }, { $set: { status: 'importing' } }, { new: true });
  if (!imp) throw new ApiError(409, found.status === 'imported' ? 'This file has already been imported.' : 'This upload is no longer waiting for import.');
  const kind = imp.kind;
  const units = unitMap(await loadCustomUnits());
  const importNumber = await generateDocNumber('excelImport');
  const filled = rows.filter((r) => r?.values && keysOf(kind).some((k) => String(r.values[k] ?? '').trim() !== ''));
  const counts = { imported: 0, incomplete: 0, failed: 0, documents: 0, value: 0 };
  try {
    const { evaluated, results, documents } = await saveRows(req, kind, filled, units, { fileHash: imp.fileHash || String(imp._id), importNumber });
    counts.documents = documents.length;
    counts.value = round2(documents.reduce((t, d) => t + (d.grandTotal || 0), 0));
    const records = filled.map((r) => {
      const e = evaluated.find((x) => x.rowNumber === r.rowNumber);
      const out = results.get(r.rowNumber) || { status: 'failed', notes: ['Not saved.'] };
      counts[out.status === 'done' ? 'imported' : out.status] += 1;
      return {
        kind, import: imp._id, rowNumber: r.rowNumber, values: e?.values || r.values, choice: r.choice || 'auto', status: out.status,
        notes: [...(e?.warnings || []), ...(out.notes || [])], totalAmount: e?.value ?? undefined, product: out.product || e?.productId || undefined,
        purchaseInvoice: out.purchaseInvoice, sale: out.sale, documentNumber: out.documentNumber, createdBy: req.user._id,
        ...(out.status === 'done' ? { completedAt: new Date() } : {}),
      };
    });
    if (records.length) await ImportRecord.insertMany(records);
  } finally {
    await ExcelImport.updateOne({ _id: imp._id }, { $set: {
      status: 'imported', importNumber, importedAt: new Date(), totalRecords: filled.length,
      imported: counts.imported, incomplete: counts.incomplete, failed: counts.failed, documents: counts.documents, totalValue: counts.value,
    } });
  }
  await recordAudit({ req, action: `${kind}_import.confirm`, entity: 'ExcelImport', entityId: imp._id, newValue: { fileName: imp.fileName, ...counts } });
  res.json({ success: true, data: await ExcelImport.findById(imp._id).populate('uploadedBy', 'name').lean() });
});

export const cancelPreview = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Import');
  const r = await ExcelImport.updateOne({ _id: req.params.id, status: 'preview', uploadedBy: req.user._id }, { $set: { status: 'cancelled' }, $unset: { file: 1 } });
  if (!r.modifiedCount) throw new ApiError(400, 'Only your own upload that is still in preview can be cancelled.');
  res.json({ success: true });
});

export const listImports = catchAsync(async (req, res) => {
  const kind = kindOf(req.params.kind);
  requireKindPermission(req, kind);
  const { page, limit, skip } = getPagination(req.query);
  const f = { kind, status: 'imported' };
  const [docs, total] = await Promise.all([
    ExcelImport.find(f).populate('uploadedBy', 'name').sort({ importedAt: -1 }).skip(skip).limit(limit).lean(),
    ExcelImport.countDocuments(f),
  ]);
  res.json({ success: true, ...buildPaginatedResponse({ docs, total, page, limit }) });
});

export const downloadOriginal = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Import');
  const imp = await ExcelImport.findById(req.params.id).select('+file fileName kind').lean();
  if (!imp?.file) throw new ApiError(404, 'The original file is not available.');
  requireKindPermission(req, imp.kind);
  res.setHeader('Content-Type', /\.xls$/i.test(imp.fileName) ? 'application/vnd.ms-excel' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${imp.fileName.replace(/["\r\n]/g, '')}"`);
  res.send(Buffer.from(imp.file.buffer || imp.file));
});

// Rows of a section (default: incomplete ones waiting to be finished).
export const listRecords = catchAsync(async (req, res) => {
  const kind = kindOf(req.params.kind);
  requireKindPermission(req, kind);
  const { page, limit, skip } = getPagination(req.query);
  const f = { kind, status: req.query.status ? { $in: String(req.query.status).split(',') } : 'incomplete' };
  if (req.query.import) f.import = requireId(req.query.import, 'Import');
  const [docs, total, incomplete] = await Promise.all([
    ImportRecord.find(f).populate('import', 'importNumber fileName').sort({ createdAt: -1, rowNumber: 1 }).skip(skip).limit(limit).lean(),
    ImportRecord.countDocuments(f),
    ImportRecord.countDocuments({ kind, status: 'incomplete' }),
  ]);
  res.json({ success: true, ...buildPaginatedResponse({ docs, total, page, limit }), incomplete });
});

// Finish an incomplete row: edit its values / item; saved as a real document as soon as it is complete.
export const updateRecord = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Record');
  const rec = await ImportRecord.findById(req.params.id);
  if (!rec) throw new ApiError(404, 'Record not found.');
  requireKindPermission(req, rec.kind);
  if (rec.status !== 'incomplete') throw new ApiError(400, 'Only an incomplete row can be changed here.');
  // Claim the row (version bump) so two people cannot save it twice; continue with the claimed, fresh copy.
  const fresh = await ImportRecord.findOneAndUpdate({ _id: rec._id, status: 'incomplete', __v: rec.__v }, { $inc: { __v: 1 } }, { new: true });
  if (!fresh) throw new ApiError(409, 'This row was just changed by someone else. Refresh and try again.');
  const units = unitMap(await loadCustomUnits());
  const row = { rowNumber: rec.rowNumber || 1, values: { ...(rec.values || {}), ...(req.body?.values || {}) }, choice: req.body?.choice || rec.choice || 'auto' };
  const imp = rec.import ? await ExcelImport.findById(rec.import).select('fileHash importNumber').lean() : null;
  const { evaluated, results, documents } = await saveRows(req, rec.kind, [row], units, { fileHash: `${imp?.fileHash || 'manual'}:${rec._id}`, importNumber: imp?.importNumber });
  const e = evaluated[0]; const out = results.get(row.rowNumber) || { status: 'incomplete', notes: [] };
  Object.assign(fresh, {
    values: e.values, choice: row.choice, status: out.status === 'failed' ? 'incomplete' : out.status, notes: [...e.warnings, ...(out.notes || [])],
    totalAmount: e.value ?? undefined, product: out.product || e.productId || undefined, purchaseInvoice: out.purchaseInvoice, sale: out.sale,
    documentNumber: out.documentNumber, ...(out.status === 'done' ? { completedAt: new Date() } : {}),
  });
  fresh.markModified('values');
  await fresh.save();
  if (out.status === 'done' && rec.import) {
    await ExcelImport.updateOne({ _id: rec.import }, { $inc: { imported: 1, incomplete: -1, documents: documents.length, totalValue: round2(documents.reduce((t, d) => t + (d.grandTotal || 0), 0) || (rec.kind === 'stock' ? e.value || 0 : 0)) } });
  }
  await recordAudit({ req, action: `${rec.kind}_import.complete_row`, entity: 'ImportRecord', entityId: rec._id, newValue: { status: fresh.status, documentNumber: fresh.documentNumber } });
  res.json({ success: true, data: fresh, message: fresh.status === 'done' ? `Saved as ${fresh.documentNumber || 'a stock entry'}.` : 'Saved - still incomplete.' });
});

// Discard an incomplete row (nothing to undo - it never changed stock or balances).
export const discardRecord = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Record');
  const rec = await ImportRecord.findById(req.params.id).select('kind status import').lean();
  if (!rec) throw new ApiError(404, 'Record not found.');
  requireKindPermission(req, rec.kind);
  const r = await ImportRecord.updateOne({ _id: rec._id, status: 'incomplete' }, { $set: { status: 'discarded' } });
  if (!r.modifiedCount) throw new ApiError(400, 'Only an incomplete row can be discarded.');
  if (rec.import) await ExcelImport.updateOne({ _id: rec.import }, { $inc: { incomplete: -1 } });
  res.json({ success: true });
});

export default {
  listFields, downloadTemplate, exportEntries, uploadFile, checkRows, confirmImport, cancelPreview, listImports, downloadOriginal,
  listRecords, updateRecord, discardRecord,
};

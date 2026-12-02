import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import ExcelImport from '../models/ExcelImport.js';
import ImportRecord from '../models/ImportRecord.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Vendor from '../models/Vendor.js';
import ApiError from '../utils/ApiError.js';
import catchAsync from '../utils/catchAsync.js';
import recordAudit from '../utils/audit.js';
import { generateDocNumber } from '../utils/docNumber.js';
import { getPagination, buildPaginatedResponse } from '../utils/pagination.js';
import { requireId, escapeRegex } from '../utils/validate.js';
import { findOrCreateProduct, cleanName } from '../utils/masters.js';
import { getShopBrand } from '../utils/shopBrand.js';
import { postStockEntry, resolveSupplier } from '../services/stockEntry.js';

// ---------- Bulk Stock Upload (Inventory > Stock Entry > Excel Stock Upload) ----------
// Template -> fill -> upload -> every row is checked (product by SKU / Barcode, quantities, price, date, duplicates)
// -> preview with errors per row -> confirmation (counts, new / existing products, total quantity) -> only valid rows
// are posted as Opening Stock / Stock Addition entries in the stock ledger. The same file cannot be imported twice,
// every upload is kept in the import history, and the rows that failed can be downloaded as an Excel error report.

const SHEET = 'Stock Upload';
const MAX_ROWS = 5000;
const key = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const COLUMNS = [
  { key: 'name', label: 'Product Name', width: 32, aliases: ['productname', 'name', 'itemname', 'product', 'item'] },
  { key: 'sku', label: 'SKU', width: 16, aliases: ['sku', 'itemcode', 'productcode', 'code'] },
  { key: 'barcode', label: 'Barcode', width: 18, aliases: ['barcode', 'ean', 'upc'] },
  { key: 'category', label: 'Category', width: 20, aliases: ['category', 'categoryname'] },
  { key: 'opening', label: 'Opening Stock', width: 14, aliases: ['openingstock', 'opening', 'openingqty', 'openingquantity'] },
  { key: 'addition', label: 'Stock Addition', width: 14, aliases: ['stockaddition', 'addition', 'addstock', 'additionqty', 'quantity', 'qty'] },
  { key: 'price', label: 'Purchase Price', width: 15, aliases: ['purchaseprice', 'costprice', 'cost', 'price', 'rate'] },
  { key: 'supplier', label: 'Supplier', width: 24, aliases: ['supplier', 'suppliername', 'vendor', 'vendorname'] },
  { key: 'date', label: 'Entry Date', width: 14, aliases: ['entrydate', 'date', 'stockdate'] },
  { key: 'remarks', label: 'Remarks', width: 32, aliases: ['remarks', 'remark', 'notes', 'note', 'reason'] },
];
const LABEL = Object.fromEntries(COLUMNS.map((c) => [c.key, c.label]));

// ---------- template ----------
export const downloadTemplate = catchAsync(async (req, res) => {
  const [brand, categories, vendors, examples] = await Promise.all([
    getShopBrand(),
    Category.find().select('name').sort({ name: 1 }).limit(900).lean(),
    Vendor.find({ status: { $ne: 'inactive' } }).select('name').sort({ name: 1 }).limit(900).lean(),
    Product.find({ status: 'active' }).populate('category', 'name').select('name sku barcode category purchasePrice').sort({ updatedAt: -1 }).limit(3).lean(),
  ]);
  const wb = new ExcelJS.Workbook();
  wb.creator = brand.name; wb.company = brand.name; wb.title = 'Stock Upload Template';
  const ws = wb.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = COLUMNS.map((c) => ({ header: c.label, key: c.key, width: c.width }));
  const head = ws.getRow(1);
  head.height = 22;
  head.eachCell((cell, i) => {
    const required = COLUMNS[i - 1].key === 'name';
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: required ? 'FF3730A3' : 'FF4F46E5' } };
    cell.alignment = { vertical: 'middle' };
  });
  ws.getCell('A1').note = 'Product Name, or a SKU / Barcode that already exists. A new name creates the product.';
  ws.getCell('E1').note = 'Quantity in the item\'s stock unit (pcs, kg, L ...). Fill Opening Stock and / or Stock Addition.';
  ws.getCell('I1').note = 'Date of the entry (DD-MM-YYYY). Blank = today. Cannot be a future date.';

  // Lists for the dropdowns (hidden sheet).
  const lists = wb.addWorksheet('Lists', { state: 'veryHidden' });
  lists.getColumn(1).values = ['Categories', ...categories.map((c) => c.name)];
  lists.getColumn(2).values = ['Suppliers', ...vendors.map((v) => v.name)];
  const LAST = 1001;
  const listRef = (col, n) => (n ? `Lists!$${col}$2:$${col}$${n + 1}` : null);
  for (let r = 2; r <= LAST; r += 1) {
    const cat = listRef('A', categories.length);
    if (cat) ws.getCell(`D${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: [cat], showErrorMessage: false, promptTitle: 'Category', prompt: 'Pick a category, or type a new one (used for new products).', showInputMessage: true };
    const sup = listRef('B', vendors.length);
    if (sup) ws.getCell(`H${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: [sup], showErrorMessage: false, promptTitle: 'Supplier', prompt: 'Optional. Pick a supplier or type a name.', showInputMessage: true };
    for (const c of ['E', 'F']) ws.getCell(`${c}${r}`).dataValidation = { type: 'decimal', operator: 'greaterThanOrEqual', allowBlank: true, formulae: [0], showErrorMessage: true, errorTitle: 'Quantity', error: 'Enter a quantity of 0 or more.' };
    ws.getCell(`G${r}`).dataValidation = { type: 'decimal', operator: 'greaterThanOrEqual', allowBlank: true, formulae: [0], showErrorMessage: true, errorTitle: 'Purchase Price', error: 'Enter a price of 0 or more.' };
    ws.getCell(`I${r}`).dataValidation = { type: 'date', operator: 'greaterThan', allowBlank: true, formulae: [new Date(2000, 0, 1)], showErrorMessage: true, errorTitle: 'Entry Date', error: 'Enter a valid date.' };
    ws.getCell(`I${r}`).numFmt = 'dd-mm-yyyy';
    ws.getCell(`G${r}`).numFmt = '#,##0.00';
  }

  // Example sheet (real items from Product Master; not imported - only the "Stock Upload" sheet is read).
  const ex = wb.addWorksheet('Example');
  ex.columns = COLUMNS.map((c) => ({ header: c.label, key: c.key, width: c.width }));
  ex.getRow(1).eachCell((cell) => { cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF6B7280' } }; });
  const today = new Date();
  examples.forEach((p, i) => ex.addRow({
    name: p.name, sku: p.sku, barcode: p.barcode || '', category: p.category?.name || '',
    opening: i === 0 ? 50 : '', addition: i === 0 ? '' : 24, price: p.purchasePrice || '', supplier: vendors[i]?.name || '', date: today, remarks: i === 0 ? 'Opening count' : 'New stock received',
  }));
  ex.addRow({ name: 'Your New Product Name', sku: '', barcode: '', category: categories[0]?.name || '', opening: 10, price: '', remarks: 'A new name creates the product' });
  ex.getColumn('date').numFmt = 'dd-mm-yyyy';
  ex.addRow([]);
  ex.addRow(['This sheet is only an example. Fill the "Stock Upload" sheet - rows here are never imported.']).font = { italic: true, color: { argb: 'FF6B7280' } };

  const help = wb.addWorksheet('Instructions');
  help.columns = [{ width: 24 }, { width: 100 }];
  help.addRow(['Stock Upload - how to fill', '']).font = { bold: true, size: 14 };
  help.addRow([]);
  [
    ['1. Product', 'Enter the Product Name, SKU or Barcode. Items are matched by SKU first, then Barcode, then exact name.'],
    ['   New products', 'If no item matches, the Product Name creates a new product (with the SKU, Barcode and Category you give).'],
    ['2. Quantity', 'Opening Stock and / or Stock Addition (at least one, more than 0), in the item\'s stock unit.'],
    ['   Opening Stock', 'Stock you already had when you started using the app.'],
    ['   Stock Addition', 'New stock received (added to the current stock).'],
    ['3. Purchase Price', 'Optional. Cost per unit; it becomes the item\'s latest purchase price.'],
    ['4. Supplier', 'Optional. Pick from the list or type a name. This does not create a purchase bill or a supplier balance.'],
    ['5. Entry Date', 'Optional (blank = today). Cannot be in the future.'],
    ['6. Remarks', 'Optional note saved with the entry.'],
    ['Checks', 'Before anything is saved you see a preview: rows with problems are shown in red with the reason. Fix them in this file and upload again, or import only the valid rows.'],
    ['Duplicates', 'The same item twice in one file is flagged. The same file cannot be imported twice.'],
    ['Error report', 'After uploading you can download the rows with errors as an Excel file, correct them and upload that file.'],
  ].forEach(([a, b]) => { const r = help.addRow([a, b]); r.getCell(1).font = { bold: !a.startsWith('   ') }; r.getCell(2).alignment = { wrapText: true }; });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="stock-upload-template.xlsx"');
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
});

// ---------- reading ----------
const pad = (n) => String(n).padStart(2, '0');
function cellValue(v, isDate) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  if (isDate && typeof v === 'number' && v > 20000 && v < 80000) {
    const p = XLSX.SSF.parse_date_code(v);
    return p ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : String(v);
  }
  return String(v).trim();
}

export function readRows(buffer) {
  let wb;
  try { wb = XLSX.read(buffer, { type: 'buffer', cellDates: true }); } catch { throw new ApiError(400, 'This file could not be read as an Excel workbook (.xlsx or .xls).'); }
  const name = wb.SheetNames.find((n) => key(n) === key(SHEET)) || wb.SheetNames.find((n) => !['lists', 'example', 'instructions'].includes(key(n)));
  const sheet = name && wb.Sheets[name];
  if (!sheet) throw new ApiError(400, 'The file has no "Stock Upload" sheet.');
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: true });
  let headerRow = -1; let map = null;
  for (let r = 0; r < Math.min(10, grid.length); r += 1) {
    const m = {};
    (grid[r] || []).forEach((cell, c) => {
      const col = COLUMNS.find((x) => x.aliases.includes(key(cell)));
      if (col && m[col.key] === undefined) m[col.key] = c;
    });
    if (Object.keys(m).length >= 2) { headerRow = r; map = m; break; }
  }
  if (!map) throw new ApiError(400, 'Column headings were not found. Use the Stock Upload template (first row: Product Name, SKU, Barcode, ...).');
  if (map.opening === undefined && map.addition === undefined) throw new ApiError(400, 'The file needs an "Opening Stock" or a "Stock Addition" column.');
  const rows = [];
  for (let r = headerRow + 1; r < grid.length; r += 1) {
    const line = grid[r] || [];
    const values = Object.fromEntries(COLUMNS.map((c) => [c.key, map[c.key] === undefined ? '' : cellValue(line[map[c.key]], c.key === 'date')]));
    if (COLUMNS.every((c) => values[c.key] === '')) continue;
    rows.push({ rowNumber: r + 1, values });
    if (rows.length > MAX_ROWS) throw new ApiError(400, `A file can have at most ${MAX_ROWS} rows - split it into smaller files.`);
  }
  return rows;
}

// ---------- checking ----------
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
export function parseDate(text) {
  const t = String(text).trim();
  let y; let m; let d; let x;
  if ((x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t))) [, y, m, d] = x.map(Number);
  else if ((x = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(t))) { [, d, m, y] = x.map(Number); if (y < 100) y += 2000; }
  else if ((x = /^(\d{1,2})[\s-]([a-z]{3})[a-z]*[\s-,]+(\d{2,4})$/i.exec(t)) && MONTHS[x[2].toLowerCase()]) { d = Number(x[1]); m = MONTHS[x[2].toLowerCase()]; y = Number(x[3]); if (y < 100) y += 2000; }
  else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(`${y}-${pad(m)}-${pad(d)}T12:00:00.000+05:30`);
  return Number.isNaN(date.getTime()) || new Date(Date.UTC(y, m - 1, d)).getUTCDate() !== d ? null : date;
}
const toNumber = (t) => {
  const s = String(t).replace(/₹|rs\.?|inr|,|\s/gi, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};
const exact = (s) => new RegExp(`^${escapeRegex(s)}$`, 'i');

// Checks every row. Returns rows with { status: 'valid' | 'invalid', errors[], warnings[], action: 'existing' | 'new',
// product, quantity } plus the confirmation summary. Nothing is saved.
export async function checkRows(rows) {
  const out = [];
  const seen = new Map(); // product id / new-product key -> first row number
  const todayEnd = new Date(); todayEnd.setHours(23, 59, 59, 999);
  for (const row of rows) {
    const v = row.values;
    const errors = []; const warnings = [];
    const name = cleanName(v.name || '', 120);
    const sku = String(v.sku || '').trim().toUpperCase().slice(0, 60);
    const barcode = String(v.barcode || '').trim().slice(0, 60);
    const num = {};
    for (const k of ['opening', 'addition', 'price']) {
      const n = toNumber(v[k]);
      if (n === null) continue;
      if (Number.isNaN(n)) errors.push(`${LABEL[k]} "${v[k]}" is not a number.`);
      else if (n < 0) errors.push(`${LABEL[k]} cannot be negative.`);
      else if (n > 1e7) errors.push(`${LABEL[k]} is too large.`);
      else num[k] = Math.round(n * 1000) / 1000;
    }
    if (!(num.opening > 0) && !(num.addition > 0) && !errors.some((e) => /Opening|Addition/.test(e))) errors.push('Enter Opening Stock or Stock Addition (more than 0).');
    let date = null;
    if (v.date) {
      date = parseDate(v.date);
      if (!date) errors.push(`Entry Date "${v.date}" is not a valid date.`);
      else if (date > todayEnd) errors.push('Entry Date cannot be in the future.');
    }

    // Product: SKU first, then Barcode, then exact name.
    let product = null; let action = null;
    const bySku = sku ? await Product.findOne({ sku }).select('name sku barcode status baseUnit unit').lean() : null;
    const byBarcode = barcode ? await Product.findOne({ barcode }).select('name sku barcode status baseUnit unit').lean() : null;
    if (bySku && byBarcode && String(bySku._id) !== String(byBarcode._id)) {
      errors.push(`SKU ${sku} is "${bySku.name}" but Barcode ${barcode} is "${byBarcode.name}".`);
    }
    product = bySku || byBarcode;
    if (!product && name) {
      const byName = await Product.findOne({ name: exact(name), status: { $ne: 'discontinued' } }).select('name sku barcode status baseUnit unit').lean();
      if (byName) { product = byName; if (sku || barcode) warnings.push(`SKU / Barcode not found - matched "${byName.name}" by name.`); }
    }
    if (product) {
      action = 'existing';
      if (product.status === 'discontinued') errors.push(`${product.name} is discontinued.`);
      if (name && product.name.toLowerCase() !== name.toLowerCase()) warnings.push(`Name differs - Product Master has "${product.name}".`);
    } else if (name) {
      action = 'new';
      if (sku && await Product.exists({ sku })) errors.push(`SKU ${sku} is already used.`);
      if (barcode && await Product.exists({ barcode })) errors.push(`Barcode ${barcode} is already used.`);
    } else {
      errors.push(sku || barcode ? `No product with ${sku ? `SKU ${sku}` : `Barcode ${barcode}`} - add the Product Name to create it.` : 'Product Name, SKU or Barcode is required.');
    }

    // Duplicates inside the file.
    const dupKey = product ? `p:${product._id}` : action === 'new' ? `n:${(sku || name).toLowerCase()}` : null;
    if (dupKey) {
      if (seen.has(dupKey)) errors.push(`Duplicate - the same product is on row ${seen.get(dupKey)}.`);
      else seen.set(dupKey, row.rowNumber);
    }
    if (v.supplier && !(await Vendor.exists({ name: exact(String(v.supplier).trim()) }))) warnings.push(`Supplier "${v.supplier}" is not in Suppliers - saved as text.`);

    out.push({
      rowNumber: row.rowNumber, values: v, status: errors.length ? 'invalid' : 'valid', errors, warnings, action,
      product: product ? { _id: product._id, name: product.name, sku: product.sku, unit: product.baseUnit || product.unit || '' } : null,
      opening: num.opening || 0, addition: num.addition || 0, quantity: Math.round(((num.opening || 0) + (num.addition || 0)) * 1000) / 1000,
      price: num.price, date: date ? date.toISOString() : null,
    });
  }
  const valid = out.filter((r) => r.status === 'valid');
  const summary = {
    total: out.length, valid: valid.length, invalid: out.length - valid.length,
    newProducts: valid.filter((r) => r.action === 'new').length,
    existingProducts: new Set(valid.filter((r) => r.action === 'existing').map((r) => String(r.product._id))).size,
    productsDetected: new Set(out.filter((r) => r.product || r.action === 'new').map((r) => (r.product ? String(r.product._id) : `n:${r.values.sku || r.values.name}`))).size,
    totalQuantity: Math.round(valid.reduce((t, r) => t + r.quantity, 0) * 1000) / 1000,
    openingQuantity: Math.round(valid.reduce((t, r) => t + r.opening, 0) * 1000) / 1000,
    additionQuantity: Math.round(valid.reduce((t, r) => t + r.addition, 0) * 1000) / 1000,
  };
  return { rows: out, summary };
}

const fileHash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
async function alreadyImported(hash) {
  return ExcelImport.findOne({ kind: 'stock', source: 'stock-upload', fileHash: hash, status: { $in: ['imported', 'importing'] } }).select('importNumber importedAt').lean();
}

// POST /stock-upload/upload (multipart "file") -> preview: checked rows + summary. Nothing is saved to stock.
export const uploadFile = catchAsync(async (req, res) => {
  if (!req.file) throw new ApiError(400, 'Choose an Excel file to upload.');
  const rows = readRows(req.file.buffer);
  if (!rows.length) throw new ApiError(400, 'The file has no rows to import.');
  const hash = fileHash(req.file.buffer);
  const before = await alreadyImported(hash);
  const checked = await checkRows(rows);
  const imp = await ExcelImport.create({
    kind: 'stock', source: 'stock-upload', fileName: req.file.originalname.slice(0, 200), fileSize: req.file.size, fileHash: hash, file: req.file.buffer,
    status: 'preview', totalRecords: rows.length, uploadedBy: req.user._id, stats: checked.summary,
  });
  res.status(201).json({
    success: true,
    data: {
      importId: imp._id, fileName: imp.fileName, ...checked,
      ...(before ? { alreadyImported: `This file was already imported (${before.importNumber}). It cannot be imported again.` } : {}),
    },
  });
});

// POST /stock-upload/:id/confirm -> re-checks the stored file and posts the valid rows (once).
export const confirmUpload = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Upload');
  const found = await ExcelImport.findOne({ _id: req.params.id, source: 'stock-upload' }).select('status uploadedBy fileHash').lean();
  if (!found) throw new ApiError(404, 'Upload not found - upload the file again.');
  if (found.status === 'imported') throw new ApiError(409, 'This upload has already been imported.');
  const before = await alreadyImported(found.fileHash);
  if (before) throw new ApiError(409, `This file was already imported (${before.importNumber}). It cannot be imported again.`);
  const imp = await ExcelImport.findOneAndUpdate({ _id: found._id, status: 'preview', uploadedBy: req.user._id }, { $set: { status: 'importing' } }, { new: true }).select('+file');
  if (!imp) throw new ApiError(409, 'This upload is no longer waiting for import (only the person who uploaded it can confirm it).');

  const importNumber = await generateDocNumber('excelImport');
  const { rows, summary } = await checkRows(readRows(Buffer.from(imp.file.buffer || imp.file)));
  const records = []; let posted = 0; let failed = 0; let quantity = 0; let created = 0;
  try {
    for (const r of rows) {
      if (r.status !== 'valid') {
        failed += 1;
        records.push({ rowNumber: r.rowNumber, values: r.values, status: 'failed', notes: [...r.errors, ...r.warnings] });
        continue;
      }
      try {
        let productId = r.product?._id;
        if (!productId) {
          const { doc, created: isNew } = await findOrCreateProduct(r.values.name, req.user._id);
          productId = doc._id;
          if (isNew) {
            created += 1;
            const set = {};
            const sku = String(r.values.sku || '').trim().toUpperCase();
            if (sku && !(await Product.exists({ sku }))) set.sku = sku;
            const barcode = String(r.values.barcode || '').trim();
            if (barcode && !(await Product.exists({ barcode }))) set.barcode = barcode;
            if (r.values.category) set.category = await findOrCreateCategory(cleanName(r.values.category, 80));
            if (r.price > 0) set.purchasePrice = r.price;
            if (Object.keys(set).length) await Product.updateOne({ _id: productId }, { $set: set });
            await recordAudit({ req, action: 'product.create', entity: 'Product', entityId: productId, newValue: { name: doc.name, via: 'stock upload' } });
          }
        }
        const supplier = await resolveSupplier({ supplierName: r.values.supplier });
        const common = {
          product: productId, unitCost: r.price, ...supplier, date: r.date ? new Date(r.date) : undefined, notes: r.values.remarks ? String(r.values.remarks).slice(0, 400) : undefined,
          user: req.user._id, referenceType: 'StockUpload', referenceId: imp._id, referenceNumber: importNumber,
        };
        if (r.opening > 0) await postStockEntry({ ...common, entryType: 'opening', quantity: r.opening, requestId: `su:${imp._id}:${r.rowNumber}:o` });
        if (r.addition > 0) await postStockEntry({ ...common, entryType: 'addition', quantity: r.addition, requestId: `su:${imp._id}:${r.rowNumber}:a` });
        posted += 1; quantity += r.quantity;
        records.push({ rowNumber: r.rowNumber, values: r.values, status: 'done', product: productId, documentNumber: importNumber, notes: r.warnings, completedAt: new Date() });
      } catch (err) {
        failed += 1;
        records.push({ rowNumber: r.rowNumber, values: r.values, status: 'failed', notes: [err.message] });
      }
    }
    if (records.length) await ImportRecord.insertMany(records.map((x) => ({ ...x, kind: 'stock', import: imp._id, choice: 'auto', createdBy: req.user._id })));
  } finally {
    await ExcelImport.updateOne({ _id: imp._id }, { $set: {
      status: 'imported', importNumber, importedAt: new Date(), totalRecords: rows.length, imported: posted, failed, incomplete: 0, documents: 0,
      stats: { ...summary, posted, failedRows: failed, createdProducts: created, postedQuantity: Math.round(quantity * 1000) / 1000 },
    } });
  }
  await recordAudit({ req, action: 'stock_upload.confirm', entity: 'ExcelImport', entityId: imp._id, newValue: { importNumber, posted, failed, quantity } });
  res.json({ success: true, data: await ExcelImport.findById(imp._id).populate('uploadedBy', 'name').lean() });
});

async function findOrCreateCategory(name) {
  if (!name) return undefined;
  const found = await Category.findOne({ name: exact(name) }).select('_id').lean();
  if (found) return found._id;
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'category';
  let slug = base;
  for (let i = 2; await Category.exists({ slug }); i += 1) slug = `${base}-${i}`;
  try { return (await Category.create({ name, slug }))._id; } catch { return (await Category.findOne({ name: exact(name) }).select('_id').lean())?._id; }
}

// DELETE /stock-upload/:id -> discard a preview.
export const cancelUpload = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Upload');
  const r = await ExcelImport.updateOne({ _id: req.params.id, source: 'stock-upload', status: 'preview', uploadedBy: req.user._id }, { $set: { status: 'cancelled' }, $unset: { file: 1 } });
  if (!r.modifiedCount) throw new ApiError(400, 'Only your own upload that is still in preview can be discarded.');
  res.json({ success: true });
});

// GET /stock-upload/history -> imported stock uploads (newest first).
export const listUploads = catchAsync(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const f = { kind: 'stock', status: 'imported' };
  const [docs, total] = await Promise.all([
    ExcelImport.find(f).populate('uploadedBy', 'name').sort({ importedAt: -1 }).skip(skip).limit(limit).lean(),
    ExcelImport.countDocuments(f),
  ]);
  res.json({ success: true, ...buildPaginatedResponse({ docs, total, page, limit }) });
});

// GET /stock-upload/:id/errors -> Excel of the rows that failed (template columns + "Errors"), ready to fix and re-upload.
export const errorReport = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Upload');
  const imp = await ExcelImport.findOne({ _id: req.params.id, kind: 'stock' }).select('+file status fileName importNumber').lean();
  if (!imp) throw new ApiError(404, 'Upload not found.');
  let bad;
  if (imp.status === 'preview' && imp.file) {
    bad = (await checkRows(readRows(Buffer.from(imp.file.buffer || imp.file)))).rows.filter((r) => r.status === 'invalid').map((r) => ({ rowNumber: r.rowNumber, values: r.values, notes: r.errors }));
  } else {
    bad = await ImportRecord.find({ import: imp._id, status: 'failed' }).sort({ rowNumber: 1 }).lean();
  }
  const brand = await getShopBrand();
  const wb = new ExcelJS.Workbook();
  wb.creator = brand.name;
  const ws = wb.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [...COLUMNS.map((c) => ({ header: c.label, key: c.key, width: c.width })), { header: 'Errors', key: 'errors', width: 60 }, { header: 'File row', key: 'row', width: 9 }];
  ws.getRow(1).eachCell((cell, i) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: i > COLUMNS.length ? 'FFBE123C' : 'FF4F46E5' } };
  });
  for (const r of bad) {
    const row = ws.addRow({ ...Object.fromEntries(COLUMNS.map((c) => [c.key, r.values?.[c.key] ?? ''])), errors: (r.notes || []).join(' | '), row: r.rowNumber });
    row.getCell(COLUMNS.length + 1).font = { color: { argb: 'FFBE123C' } };
    row.getCell(COLUMNS.length + 1).alignment = { wrapText: true, vertical: 'top' };
  }
  if (!bad.length) ws.addRow({ name: 'No errors - every row was valid.' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="stock-upload-errors-${(imp.importNumber || 'preview').replace(/[^a-z0-9]+/gi, '-')}.xlsx"`);
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
});

export default { downloadTemplate, uploadFile, confirmUpload, cancelUpload, listUploads, errorReport };

// Stock Entry + Excel Stock Upload + Stock Summary report (2026-12-02).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { start, stop, api, tokenFor, USERS, stockOf } from './helpers.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Inventory from '../models/Inventory.js';
import InventoryTransaction from '../models/InventoryTransaction.js';
import ExcelImport from '../models/ExcelImport.js';
import { mainStoreId } from '../utils/storeGuard.js';

let base; let admin;
const tag = Date.now().toString(36).toUpperCase();
const s = {};

const entry = (body) => api('POST', '/inventory/stock-entry', { token: admin, body });
async function stockFile(rows, { sheet = 'Stock Upload', headers } = {}) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  ws.addRow(headers || ['Product Name', 'SKU', 'Barcode', 'Category', 'Opening Stock', 'Stock Addition', 'Purchase Price', 'Supplier', 'Entry Date', 'Remarks']);
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
async function upload(buffer, name = 'stock.xlsx') {
  const form = new FormData();
  form.append('file', new Blob([buffer]), name);
  const r = await fetch(`${base}/stock-upload/upload`, { method: 'POST', headers: { Authorization: `Bearer ${admin}` }, body: form });
  return { status: r.status, body: await r.json() };
}
const download = async (path) => {
  const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${admin}` } });
  const wb = new ExcelJS.Workbook();
  if (r.status === 200) await wb.xlsx.load(Buffer.from(await r.arrayBuffer()));
  return { status: r.status, wb };
};

before(async () => {
  base = await start();
  admin = await tokenFor(USERS.admin);
  s.product = await Product.create({ name: `QA Stock Entry Item ${tag}`, sku: `QASE${tag}`, barcode: `89${Date.now()}`, reorderLevel: 5, sellingPrice: 30 });
});
after(stop);

test('SE-01 opening stock + addition update stock at once, keep price / supplier / user, and are recorded once', async () => {
  const id = String(s.product._id);
  let r = await entry({ product: id, entryType: 'opening', quantity: 10, unitCost: 18.5, supplierName: `QA Supplier ${tag}`, requestId: `op-${tag}`, notes: 'count' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.currentStock, 10);
  const again = await entry({ product: id, entryType: 'opening', quantity: 10, requestId: `op-${tag}` });
  assert.equal(again.status, 200);
  assert.equal(again.body.duplicate, true, 'same request id is not posted twice');
  assert.equal(await stockOf(id), 10);
  const txn = await InventoryTransaction.findOne({ requestId: `se:op-${tag}` }).lean();
  assert.equal(txn.type, 'opening_stock');
  assert.equal(txn.unitCost, 18.5);
  assert.equal(txn.supplierName, `QA Supplier ${tag}`);
  assert.ok(txn.user && txn.recordedAt);
  assert.equal((await Product.findById(id).lean()).purchasePrice, 18.5, 'price becomes the latest cost');

  r = await entry({ product: id, entryType: 'addition', quantity: 6, date: '2026-11-15' });
  assert.equal(r.status, 201);
  assert.equal(await stockOf(id), 16);
  const add = await InventoryTransaction.findById(r.body.data.transaction._id).lean();
  assert.match(add.notes, /^Stock Addition/);
  assert.equal(new Date(add.createdAt).toISOString().slice(0, 10), '2026-11-15', 'back-dated entry');
});

test('SE-02 damaged stock leaves sellable stock; stock never goes below zero; bad input refused', async () => {
  const id = String(s.product._id);
  const store = await mainStoreId();
  const before = (await Inventory.findOne({ product: id, store }).lean()).damagedStock || 0;
  const r = await entry({ product: id, entryType: 'damaged', quantity: 3, notes: 'broken' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const inv = await Inventory.findOne({ product: id, store }).lean();
  assert.equal(inv.currentStock, 13);
  assert.equal(inv.damagedStock, before + 3);

  const count = await InventoryTransaction.countDocuments({ product: id });
  assert.equal((await entry({ product: id, entryType: 'adjustment', quantity: -100, notes: 'x' })).status, 400, 'below zero');
  assert.equal((await entry({ product: id, entryType: 'damaged', quantity: 50, notes: 'x' })).status, 400, 'damaged more than stock');
  assert.equal(await InventoryTransaction.countDocuments({ product: id }), count, 'a refused entry leaves no ledger row');
  assert.equal(await stockOf(id), 13);
  assert.equal((await entry({ product: id, entryType: 'opening', quantity: -1 })).status, 400);
  assert.equal((await entry({ product: id, entryType: 'addition', quantity: 1, date: '2099-01-01' })).status, 400, 'future date');
  assert.equal((await entry({ product: id, entryType: 'teleport', quantity: 1 })).status, 400);
  assert.equal((await entry({ product: id, entryType: 'addition', quantity: 1, unitCost: -5 })).status, 400);

  const adj = await entry({ product: id, entryType: 'adjustment', quantity: -1, notes: 'recount' });
  assert.equal(adj.status, 201);
  assert.equal(await stockOf(id), 12);
});

test('SE-03 stock movement history lists entries with their type, user and price', async () => {
  const r = await api('GET', `/inventory/stock-entries?product=${s.product._id}&limit=50`, { token: admin });
  assert.equal(r.status, 200);
  const types = r.body.data.map((x) => x.entryType);
  for (const t of ['Opening Stock', 'Stock Addition', 'Damaged Stock', 'Stock Adjustment']) assert.ok(types.includes(t), t);
  assert.ok(r.body.data.every((x) => x.user?.name));
  const opening = await api('GET', `/inventory/stock-entries?product=${s.product._id}&type=opening`, { token: admin });
  assert.deepEqual(opening.body.data.map((x) => x.entryType), ['Opening Stock']);
});

test('SE-04 Stock Summary report: opening / purchased / sold / returned / damaged reconcile with live stock', async () => {
  const r = await api('GET', `/inventory/report?stockType=summary&search=${encodeURIComponent(`QASE${tag}`)}`, { token: admin });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = r.body.data.data.find((x) => x.sku === `QASE${tag}`);
  assert.ok(row);
  assert.equal(row.currentStock, 12);
  assert.equal(row.damaged, 3);
  assert.equal(row.opening + row.purchased - row.sold + row.returned - row.damaged + row.adjusted, row.currentStock);
  assert.equal(row.purchasePrice, 18.5);
  assert.equal(row.sellingPrice, 30);
  assert.equal(row.value, 222);
  assert.equal(row.stockStatus, 'In Stock');
  assert.ok(row.code.includes(s.product.barcode), 'SKU / Barcode column');
  for (const k of ['products', 'quantity', 'value']) assert.ok(r.body.data.summary.some((x) => x.key === k));

  // Period: entries before the period roll into the opening.
  const p = await api('GET', `/inventory/report?stockType=summary&from=2026-11-20&search=QASE${tag}`, { token: admin });
  const pr = p.body.data.data[0];
  assert.equal(pr.currentStock, 12);
  assert.equal(pr.opening + pr.purchased - pr.sold + pr.returned - pr.damaged + pr.adjusted, 12);
  assert.equal((await api('GET', '/inventory/report?stockType=summary&from=2026-12-02&to=2026-12-01', { token: admin })).status, 400);
  const low = await api('GET', '/inventory/report?stockType=summary&stockStatus=low_stock&limit=200', { token: admin });
  assert.ok(low.body.data.data.every((x) => x.stockStatus === 'Low Stock' && x.tone === 'low'));

  const x = await download(`/inventory/report/export?stockType=summary&format=xlsx&search=QASE${tag}`);
  assert.equal(x.status, 200);
  let totalRow = false;
  x.wb.worksheets[0].eachRow((rw) => { if (rw.getCell(1).value === 'Total') totalRow = rw.getCell(12).value?.formula?.startsWith('SUM('); });
  assert.ok(totalRow, 'Excel totals row with SUM formulas');
});

test('SE-05 template: columns, dropdowns, example and instructions', async () => {
  const { status, wb } = await download('/stock-upload/template');
  assert.equal(status, 200);
  const ws = wb.getWorksheet('Stock Upload');
  assert.deepEqual(ws.getRow(1).values.slice(1), ['Product Name', 'SKU', 'Barcode', 'Category', 'Opening Stock', 'Stock Addition', 'Purchase Price', 'Supplier', 'Entry Date', 'Remarks']);
  if (await Category.exists({})) assert.equal(ws.getCell('D2').dataValidation?.type, 'list', 'category dropdown');
  assert.equal(ws.getCell('E2').dataValidation?.type, 'decimal');
  assert.equal(ws.getCell('I2').dataValidation?.type, 'date');
  assert.ok(wb.getWorksheet('Example') && wb.getWorksheet('Instructions'));
});

test('SE-06 upload -> preview with errors -> confirm valid rows only -> no double import -> error report + history', async () => {
  const existing = s.product;
  const file = await stockFile([
    [existing.name, existing.sku, '', '', 5, '', 20, '', '01-12-2026', 'top up'], // valid, existing by SKU
    [`QA Upload New ${tag}`, `QAUP${tag}`, `77${Date.now()}`, `QA Upload Cat ${tag}`, '', 4, 9.75, '', '', ''], // valid, new product
    ['', existing.sku, '', '', 1, '', '', '', '', ''], // duplicate SKU in the file
    [`QA Bad Qty ${tag}`, '', '', '', -2, '', '', '', '', ''], // negative
    ['', `NOPE${tag}`, '', '', 3, '', '', '', '', ''], // unknown SKU, no name
    [`QA Future ${tag}`, '', '', '', 1, '', '', '', '2099-01-01', ''], // future date
    [`QA No Qty ${tag}`, '', '', '', '', '', 5, '', '', ''], // no quantity
  ]);
  const before = await stockOf(existing._id);
  const up = await upload(file);
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const { summary, rows, importId } = up.body.data;
  assert.equal(summary.total, 7);
  assert.equal(summary.valid, 2);
  assert.equal(summary.invalid, 5);
  assert.equal(summary.newProducts, 1);
  assert.equal(summary.existingProducts, 1);
  assert.equal(summary.totalQuantity, 9);
  const reason = (n) => rows.find((r) => r.rowNumber === n).errors.join(' ');
  assert.match(reason(4), /Duplicate/);
  assert.match(reason(5), /negative/);
  assert.match(reason(6), /add the Product Name/);
  assert.match(reason(7), /future/);
  assert.match(reason(8), /Opening Stock or Stock Addition/);
  assert.equal(await stockOf(existing._id), before, 'preview saves nothing');

  const pre = await download(`/stock-upload/${importId}/errors`);
  assert.equal(pre.status, 200);
  assert.equal(pre.wb.worksheets[0].rowCount, 6, 'header + 5 invalid rows');
  assert.equal(pre.wb.worksheets[0].getRow(1).getCell(11).value, 'Errors');

  const c = await api('POST', `/stock-upload/${importId}/confirm`, { token: admin });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.data.imported, 2);
  assert.equal(c.body.data.failed, 5);
  assert.equal(c.body.data.stats.createdProducts, 1);
  assert.equal(c.body.data.stats.postedQuantity, 9);
  assert.equal(await stockOf(existing._id), before + 5);
  const made = await Product.findOne({ sku: `QAUP${tag}` }).populate('category', 'name').lean();
  assert.ok(made, 'new product created with its SKU');
  assert.equal(made.category?.name, `QA Upload Cat ${tag}`);
  assert.equal(made.purchasePrice, 9.75);
  assert.equal(await stockOf(made._id), 4);
  const t = await InventoryTransaction.findOne({ product: existing._id, referenceType: 'StockUpload' }).lean();
  assert.equal(t.type, 'opening_stock');
  assert.equal(new Date(t.createdAt).toISOString().slice(0, 10), '2026-12-01');

  assert.equal((await api('POST', `/stock-upload/${importId}/confirm`, { token: admin })).status, 409, 'confirm twice');
  const again = await upload(file);
  assert.match(again.body.data.alreadyImported, /already imported/);
  assert.equal((await api('POST', `/stock-upload/${again.body.data.importId}/confirm`, { token: admin })).status, 409, 'same file twice');
  assert.equal(await stockOf(existing._id), before + 5, 'no double stock');

  const errs = await download(`/stock-upload/${importId}/errors`);
  assert.equal(errs.wb.worksheets[0].rowCount, 6);
  const hist = await api('GET', '/stock-upload/history', { token: admin });
  assert.ok(hist.body.data.some((h) => String(h._id) === String(importId) && h.imported === 2));
  assert.equal((await ExcelImport.findById(importId).lean()).source, 'stock-upload');
});

test('SE-07 upload refuses files without the right columns', async () => {
  const r = await upload(await stockFile([['x', 1]], { headers: ['Foo', 'Bar'] }));
  assert.equal(r.status, 400);
  const notExcel = await upload(Buffer.from('hello'), 'x.txt');
  assert.equal(notExcel.status, 400);
});

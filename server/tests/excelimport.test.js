// Excel Import / Export for Purchase, Sale and Stock Entry (2026-12-01): templates, all-optional columns,
// real documents where possible, incomplete rows kept and finished later, no duplicates on re-import.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { start, stop, api, tokenFor, USERS, stockOf } from './helpers.js';
import Product from '../models/Product.js';
import Vendor from '../models/Vendor.js';
import PurchaseInvoice from '../models/PurchaseInvoice.js';
import Sale from '../models/Sale.js';
import ImportRecord from '../models/ImportRecord.js';
import InventoryTransaction from '../models/InventoryTransaction.js';

let base; let admin; let cashier;
const tag = Date.now().toString(36).toUpperCase();
const s = {};

async function sheet(headers, rows, type = 'xlsx') {
  if (type === 'xls') {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([headers, ...rows]), 'S');
    return XLSX.write(book, { type: 'buffer', bookType: 'xls' });
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('S');
  ws.addRow(headers);
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
async function upload(kind, buffer, name = 'file.xlsx', token = admin) {
  const form = new FormData();
  form.append('file', new Blob([buffer]), name);
  const r = await fetch(`${base}/excel-import/${kind}/upload`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  return { status: r.status, body: await r.json() };
}
const confirm = (id, rows) => api('POST', `/excel-import/imports/${id}/confirm`, { token: admin, body: { rows } });
const xlsxRows = async (path, token = admin) => {
  const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await r.arrayBuffer()));
  return { status: r.status, rows: wb.worksheets[0].getSheetValues().filter(Boolean).map((row) => row.slice(1)) };
};

before(async () => {
  base = await start();
  admin = await tokenFor(USERS.admin);
  cashier = await tokenFor(USERS.cashier);
  s.P = (await Product.create({ name: `QA XL Oil ${tag}`, sku: `QAXLOIL${tag}`, sellingUnit: 'l', baseUnit: 'l', sellingPrice: 180 })).toObject();
});
after(stop);

test('XL-01 one template per section, every column optional; access follows the section', async () => {
  const p = await xlsxRows('/excel-import/purchase/template');
  assert.equal(p.status, 200);
  assert.deepEqual(p.rows[0], ['Purchase Date', 'Supplier Name', 'Supplier Invoice Number', 'Item Code', 'Item Name', 'Category', 'Quantity', 'Unit', 'Purchase Rate', 'Discount %', 'GST %', 'Total Amount', 'Remarks']);
  assert.deepEqual((await xlsxRows('/excel-import/sale/template')).rows[0], ['Bill Date', 'Bill No.', 'Customer Name', 'Customer Mobile', 'Item Code', 'Item Name', 'Quantity', 'Unit', 'Rate', 'Discount (Rs)', 'Payment Mode', 'Amount Received', 'Remarks']);
  assert.deepEqual((await xlsxRows('/excel-import/stock/template')).rows[0], ['Date', 'Item Code', 'Item Name', 'Quantity', 'Unit', 'Entry Type', 'Reason / Remarks']);
  assert.equal((await fetch(`${base}/excel-import/purchase/template`, { headers: { Authorization: `Bearer ${cashier}` } })).status, 403, 'cashier: no purchase access');
  assert.equal((await fetch(`${base}/excel-import/sale/template`, { headers: { Authorization: `Bearer ${cashier}` } })).status, 200, 'cashier: sale template');
});

test('XL-02 purchase: complete rows become one real purchase; the rest are kept as incomplete; no duplicates', async () => {
  const H = ['Purchase Date', 'Supplier Name', 'Supplier Invoice Number', 'Item Name', 'Category', 'Quantity', 'Unit', 'Purchase Rate', 'GST %', 'Total Amount', 'Remarks'];
  const buf = await sheet(H, [
    ['2026-11-20', `QA XL Supplier ${tag}`, `XB-${tag}`, s.P.name, '', 10, 'l', 100, 5, '', ''], // existing item
    ['2026-11-20', `QA XL Supplier ${tag}`, `XB-${tag}`, `QA XL Rice ${tag}`, `QA XL Grains ${tag}`, 25, 'kg', '', '', 1000, ''], // new item, rate from total
    ['', '', '', s.P.name, '', 5, '', '', '', '', 'no supplier'],
    ['', `QA XL Supplier ${tag}`, '', '', '', '', '', '', '', 500, 'only a total'],
    ['', `QA XL Supplier ${tag}`, '', s.P.name, '', 'abc', '', '', '', '', ''],
    [],
  ]);
  const up = await upload('purchase', buf, 'purchases.xlsx');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const rows = up.body.data.rows;
  assert.equal(rows.length, 5, 'blank row skipped, nothing rejected');
  assert.deepEqual(rows.map((r) => r.ready), [true, true, false, false, false]);
  assert.equal(rows[1].action, 'create');
  assert.match(rows[2].reason, /No supplier/);
  assert.equal(rows[3].warnings.length, 0, 'blank optional values are not errors');
  assert.match(rows[4].warnings.join(' '), /"abc" is not a number/);
  assert.equal(await stockOf(s.P._id), 0, 'preview changes nothing');

  const ok = await confirm(up.body.data.importId, rows.map(({ rowNumber, values, choice }) => ({ rowNumber, values, choice })));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.data.totalRecords, ok.body.data.imported, ok.body.data.incomplete, ok.body.data.documents], [5, 2, 3, 1]);
  const vendor = await Vendor.findOne({ name: `QA XL Supplier ${tag}` }).lean();
  const inv = await PurchaseInvoice.findOne({ vendor: vendor._id, vendorInvoiceNumber: `XB-${tag}` }).lean();
  assert.ok(inv, 'a real purchase (invoice) was made');
  assert.equal(inv.items.length, 2);
  assert.equal(inv.grandTotal, 2050, '10 x 100 + 5% = 1050, rice 1000 from the total');
  assert.equal(new Date(inv.invoiceDate).toISOString().slice(0, 10), '2026-11-20', 'bill date kept');
  assert.equal(await stockOf(s.P._id), 10);
  const rice = await Product.findOne({ name: `QA XL Rice ${tag}` }).lean();
  assert.equal(rice.baseUnit, 'kg');
  assert.equal(await stockOf(rice._id), 25);
  s.vendor = vendor._id;

  // Same file again: the supplier bill already exists, so nothing is added twice.
  const again = await upload('purchase', buf, 'purchases.xlsx');
  assert.match(again.body.data.alreadyImported, /already imported/);
  const ok2 = await confirm(again.body.data.importId, again.body.data.rows.map(({ rowNumber, values, choice }) => ({ rowNumber, values, choice })));
  assert.equal(ok2.body.data.imported, 0);
  assert.equal(await stockOf(s.P._id), 10, 'no duplicate stock');

  // Finish an incomplete row later.
  const inc = await api('GET', '/excel-import/purchase/records', { token: admin });
  const noSupplier = inc.body.data.find((r) => r.values.remarks === 'no supplier');
  const done = await api('PUT', `/excel-import/records/${noSupplier._id}`, { token: admin, body: { values: { party: `QA XL Supplier ${tag}`, rate: '90' } } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.data.status, 'done');
  assert.equal(await stockOf(s.P._id), 15);
  const onlyTotal = inc.body.data.find((r) => r.values.remarks === 'only a total');
  assert.equal((await api('POST', `/excel-import/records/${onlyTotal._id}/discard`, { token: admin })).status, 200);
  assert.equal((await ImportRecord.findById(onlyTotal._id).lean()).status, 'discarded');
});

test('XL-03 sale: rows with the same Bill No. become one saved bill; unbillable rows kept; re-import adds nothing', async () => {
  const H = ['Bill Date', 'Bill No.', 'Customer Name', 'Customer Mobile', 'Item Name', 'Quantity', 'Rate', 'Discount (Rs)', 'Payment Mode', 'Amount Received'];
  const mobile = `9${String(Date.now()).slice(-9)}`;
  const buf = await sheet(H, [
    ['2026-11-25', `S-${tag}`, `QA XL Customer ${tag}`, mobile, s.P.name, 2, '', '', 'UPI', 300], // Product Master price 180
    ['2026-11-25', `S-${tag}`, '', '', s.P.name, 1, 150, 10, '', ''],
    ['', '', '', '', `QA XL Unknown ${tag}`, 1, 50, '', '', ''], // not in Product Master
    ['', '', '', '', s.P.name, 9999, '', '', '', ''], // more than the stock
  ]);
  const up = await upload('sale', buf, 'sales.xlsx', cashier);
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.deepEqual(up.body.data.rows.map((r) => r.ready), [true, true, false, false]);
  assert.match(up.body.data.rows[3].reason, /Not enough stock/);
  const rows = up.body.data.rows.map(({ rowNumber, values, choice }) => ({ rowNumber, values, choice }));
  const r = await api('POST', `/excel-import/imports/${up.body.data.importId}/confirm`, { token: cashier, body: { rows } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.data.imported, r.body.data.incomplete, r.body.data.documents], [2, 2, 1]);
  const sale = await Sale.findOne({ clientRequestId: new RegExp(`b:s-${tag.toLowerCase()}$`) }).populate('customer').lean();
  assert.ok(sale, 'a real bill was saved');
  assert.equal(sale.items.length, 2);
  assert.equal(sale.grandTotal, 500, '2 x 180 + 150 - 10');
  assert.equal(sale.amountPaid, 300);
  assert.equal(sale.amountDue, 200, 'rest on the customer account');
  assert.equal(sale.customer.phone, mobile);
  assert.equal(new Date(sale.createdAt).toISOString().slice(0, 10), '2026-11-25', 'bill date kept');
  assert.equal(await stockOf(s.P._id), 12, '15 - 3');

  const again = await upload('sale', buf, 'sales.xlsx', cashier);
  const r2 = await api('POST', `/excel-import/imports/${again.body.data.importId}/confirm`, { token: cashier, body: { rows: again.body.data.rows.map(({ rowNumber, values, choice }) => ({ rowNumber, values, choice })) } });
  assert.equal(r2.body.data.documents, 0, 'no second bill');
  assert.equal(await Sale.countDocuments({ clientRequestId: sale.clientRequestId }), 1);
  assert.equal(await stockOf(s.P._id), 12);
});

test('XL-04 stock entry: opening / add / remove / damage, in any unit; never below zero; .xls works', async () => {
  const buf = await sheet(['Item Name', 'Qty', 'Unit', 'Entry Type', 'Reason'], [
    [s.P.name, 500, 'ml', 'Add', 'found in store'],
    [s.P.name, 2, '', 'Remove', 'used'],
    [s.P.name, 1, '', 'Damage', 'leaking'],
    [s.P.name, -3, '', '', 'negative = remove'],
    [s.P.name, 9999, '', 'Remove', ''],
    [`QA XL Sugar ${tag}`, 10, 'kg', 'Opening', ''],
    ['', 4, '', '', 'no item'],
  ], 'xls');
  const up = await upload('stock', buf, 'stock.xls');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.deepEqual(up.body.data.rows.map((r) => r.ready), [true, true, true, true, false, true, false]);
  const r = await confirm(up.body.data.importId, up.body.data.rows.map(({ rowNumber, values, choice }) => ({ rowNumber, values, choice })));
  assert.deepEqual([r.body.data.imported, r.body.data.incomplete], [5, 2]);
  assert.equal(await stockOf(s.P._id), 6.5, '12 + 0.5 - 2 - 1 - 3');
  const sugar = await Product.findOne({ name: `QA XL Sugar ${tag}` }).lean();
  assert.equal(await stockOf(sugar._id), 10);
  const types = (await InventoryTransaction.find({ product: s.P._id, referenceNumber: r.body.data.importNumber }).lean()).map((t) => t.type).sort();
  assert.deepEqual(types, ['damage', 'stock_adjustment', 'stock_adjustment', 'stock_adjustment']);
});

test('XL-05 export each section in its template columns; history keeps the original file', async () => {
  const p = await xlsxRows('/excel-import/purchase/export?from=2026-11-20&to=2026-11-20');
  assert.equal(p.status, 200);
  assert.ok(p.rows.some((row) => row.includes(`XB-${tag}`)), 'purchase lines exported');
  const sl = await xlsxRows('/excel-import/sale/export?from=2026-11-25&to=2026-11-25');
  assert.ok(sl.rows.some((row) => row.includes(s.P.name)));
  const st = await xlsxRows('/excel-import/stock/export');
  assert.ok(st.rows.some((row) => row.includes('Damage')));
  const hist = await api('GET', '/excel-import/stock/imports', { token: admin });
  assert.ok(hist.body.data.length >= 1);
  const file = await fetch(`${base}/excel-import/imports/${hist.body.data[0]._id}/file`, { headers: { Authorization: `Bearer ${admin}` } });
  assert.equal(file.status, 200);
  await Vendor.deleteOne({ _id: s.vendor });
});

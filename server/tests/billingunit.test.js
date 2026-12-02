// Billing: manual unit entry (2026-12-02). The unit is optional; a typed unit the item cannot convert to (Bag, Box,
// any new word) is a manual unit: rate per that unit, GST and total from it, stock = quantity x "1 unit = N stock units".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { start, stop, api, tokenFor, USERS, stockOf } from './helpers.js';
import Product from '../models/Product.js';
import Settings from '../models/Settings.js';

let base; let admin; let cashier; let P;
const tag = Date.now().toString(36).toUpperCase();
const bill = (items, token = cashier) => api('POST', '/sales/simple', { token, body: { items, paymentMethod: 'cash' } });

before(async () => {
  base = await start();
  admin = await tokenFor(USERS.admin);
  cashier = await tokenFor(USERS.cashier);
  P = await Product.create({ name: `QA Loose Rice ${tag}`, sku: `QALR${tag}`, baseUnit: 'kg', sellingUnit: 'kg', purchaseUnit: 'kg', sellingPrice: 60, gstRate: 5 });
  const r = await api('POST', '/inventory/stock-entry', { token: admin, body: { product: String(P._id), entryType: 'opening', quantity: 100 } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
});
after(async () => { await Product.deleteOne({ _id: P._id }); await stop(); });

test('BU-01 typed unit "Bag" with a manual rate: amount, GST and total follow; stock = qty x stock per bag', async () => {
  const gstType = (await Settings.findOne().lean())?.gstType;
  const r = await bill([{ product: String(P._id), quantity: 2, unit: 'Bag', unitFactor: 5, rate: 300 }]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const line = r.body.data.items[0];
  assert.equal(line.unit, 'Bag');
  assert.equal(line.manualUnit, true);
  assert.equal(line.unitFactor, 5);
  assert.equal(line.unitPrice, 300);
  assert.equal(line.grossAmount, 600);
  assert.equal(line.taxAmount, 30, '5% GST from the product');
  assert.equal(line.totalAmount, 630);
  assert.equal(r.body.data.grandTotal, 630);
  if (gstType !== 'inter') assert.equal(r.body.data.cgst + r.body.data.sgst, 30);
  assert.equal(await stockOf(P._id), 90, '2 bags x 5 kg');

  // The unit shows on the A4 invoice's Excel export.
  const x = await fetch(`${base}/sales/print/invoice/${r.body.data._id}?format=xlsx`, { headers: { Authorization: `Bearer ${admin}` } });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await x.arrayBuffer()));
  let shown = false;
  wb.getWorksheet('Tax Invoice').eachRow((row) => { if (row.getCell(7).value === 'Bag' && row.getCell(6).value === 2) shown = true; });
  assert.ok(shown, 'quantity 2 Bag on the invoice');
  // A partial return of 1 bag puts 5 kg back.
  const ret = await api('POST', '/sales/returns', { token: admin, body: { saleId: r.body.data._id, items: [{ lineIndex: 0, quantity: 1 }], refundMethod: 'cash' } });
  assert.equal(ret.status, 201, JSON.stringify(ret.body));
  assert.equal(ret.body.data.totalRefund, 315);
  assert.equal(await stockOf(P._id), 95);
});

test('BU-02 unit is optional; known names and plurals still convert; rate blank = catalogue rate per typed unit', async () => {
  let r = await bill([{ product: String(P._id), quantity: 1.5 }]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.items[0].unit, 'kg', 'blank unit = selling unit');
  assert.equal(r.body.data.items[0].grossAmount, 90);

  r = await bill([{ product: String(P._id), quantity: 500, unit: 'Grams' }]);
  assert.equal(r.status, 201);
  assert.equal(r.body.data.items[0].unit, 'g', '"Grams" is the gram unit');
  assert.equal(r.body.data.items[0].grossAmount, 30);
  assert.ok(!r.body.data.items[0].manualUnit);

  // "Boxes" (a pack word the item has no conversion for) without a rate: 1 box = 2 kg -> 2 x Rs.60 = Rs.120 per box.
  const before = await stockOf(P._id);
  r = await bill([{ product: String(P._id), quantity: 3, unit: 'Boxes', unitFactor: 2 }]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.items[0].unit, 'Boxes');
  assert.equal(r.body.data.items[0].unitPrice, 120);
  assert.equal(r.body.data.items[0].grossAmount, 360);
  assert.equal(await stockOf(P._id), before - 6);
});

test('BU-03 refused: wrong measure, bad factor, more than the stock', async () => {
  assert.equal((await bill([{ product: String(P._id), quantity: 1, unit: 'Litres', rate: 10 }])).status, 400, 'rice in litres');
  assert.equal((await bill([{ product: String(P._id), quantity: 1, unit: 'Bag', unitFactor: 0, rate: 10 }])).status, 400);
  const left = await stockOf(P._id);
  const r = await bill([{ product: String(P._id), quantity: 1, unit: 'Sack', unitFactor: left + 1, rate: 10 }]);
  assert.equal(r.status, 400, 'more than the stock');
  assert.equal(await stockOf(P._id), left);
});

// Low Stock / Expiry Management / Stock Overview / Stock Reports are one connected view (2026-12-02): a sale, stock
// entry or batch change shows up on every screen, the counts agree everywhere, and there are no duplicate rows.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { start, stop, api, tokenFor, USERS, stockOf } from './helpers.js';
import Product from '../models/Product.js';
import Batch from '../models/Batch.js';
import { stockAlertCounts } from '../services/stockReport.js';

let base; let admin; let cashier; let P;
const tag = Date.now().toString(36).toUpperCase();
const report = async (q) => (await api('GET', `/inventory/report?${new URLSearchParams({ limit: '200', ...q })}`, { token: admin })).body.data;
const dashboard = async () => (await api('GET', '/inventory/dashboard', { token: admin })).body.data;
const rowOf = (r) => r.data.find((x) => x.sku === `QASA${tag}`);
const download = async (path) => {
  const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${admin}` } });
  return { status: r.status, type: r.headers.get('content-type'), buf: Buffer.from(await r.arrayBuffer()) };
};

before(async () => {
  base = await start();
  admin = await tokenFor(USERS.admin);
  cashier = await tokenFor(USERS.cashier);
  P = await Product.create({ name: `QA Alert Item ${tag}`, sku: `QASA${tag}`, baseUnit: 'pcs', sellingUnit: 'pcs', reorderLevel: 10, sellingPrice: 20, purchasePrice: 12, status: 'active' });
  await api('POST', '/inventory/stock-entry', { token: admin, body: { product: String(P._id), entryType: 'opening', quantity: 15 } });
});
after(async () => { await Batch.deleteMany({ product: P._id }); await stop(); });

test('SA-01 a sale below the minimum level moves the item onto Low Stock everywhere, with matching counts', async () => {
  assert.equal(rowOf(await report({ stockType: 'reorder', search: `QASA${tag}` })), undefined, '15 > minimum 10');
  const before = await dashboard();

  const sale = await api('POST', '/sales/simple', { token: cashier, body: { items: [{ product: String(P._id), quantity: 7, unit: 'pcs' }], paymentMethod: 'cash' } });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  assert.equal(await stockOf(P._id), 8);

  const low = rowOf(await report({ stockType: 'low_stock', search: `QASA${tag}` }));
  assert.ok(low, 'on Low Stock');
  assert.equal(low.currentStock, 8);
  assert.equal(low.reorderLevel, 10);
  assert.equal(low.shortfall, 2);
  assert.equal(low.reorderValue, 24, 'shortfall x purchase price');
  assert.equal(low.stockStatus, 'Low Stock');
  assert.equal(rowOf(await report({ stockType: 'summary', search: `QASA${tag}` })).stockStatus, 'Low Stock', 'Stock Reports agrees');

  const after = await dashboard();
  assert.equal(after.cards.lowStock, before.cards.lowStock + 1, 'Stock Overview card');
  assert.ok(after.lowStock.some((x) => x.sku === `QASA${tag}`) || after.cards.lowStock > 8, 'listed in Needs reorder (top 8)');
});

test('SA-02 damaged stock to zero -> Out of Stock; every screen and the bell give the same counts; no duplicate rows', async () => {
  const r = await api('POST', '/inventory/stock-entry', { token: admin, body: { product: String(P._id), entryType: 'damaged', quantity: 8, notes: 'water damage' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const out = rowOf(await report({ stockType: 'out_of_stock', search: `QASA${tag}` }));
  assert.ok(out, 'on Out of Stock');
  assert.equal(out.tone, 'out');

  const [lowR, outR, reorderR, dash, alerts] = await Promise.all([
    report({ stockType: 'low_stock', status: 'active', limit: '1' }), report({ stockType: 'out_of_stock', status: 'active', limit: '1' }),
    report({ stockType: 'reorder', status: 'active', limit: '1' }), dashboard(), stockAlertCounts(),
  ]);
  assert.equal(dash.cards.lowStock, lowR.pagination.total);
  assert.equal(dash.cards.outOfStock, outR.pagination.total);
  assert.equal(reorderR.pagination.total, lowR.pagination.total + outR.pagination.total, 'Low & Out = Low + Out');
  assert.equal(alerts.lowStock, dash.cards.lowStock, 'notification bell = cards');
  assert.equal(alerts.outOfStock, dash.cards.outOfStock);
  const bell = (await api('GET', '/notifications', { token: admin })).body.data;
  if (alerts.outOfStock) assert.ok(bell.some((n) => n.message.startsWith(`${alerts.outOfStock} product(s) are out of stock`)));

  const all = await report({ stockType: 'all', limit: '5000' });
  const ids = all.data.map((x) => x.productId);
  assert.equal(new Set(ids).size, ids.length, 'one row per product');
});

test('SA-03 Expiry Management: expired / expiring batches with status, date range, and the same counts on the dashboard', async () => {
  const day = 86400000;
  await Batch.create([
    { batchNumber: `QAEXP-${tag}`, product: P._id, purchasePrice: 12, sellingPrice: 20, quantity: 5, availableQuantity: 5, expiryDate: new Date(Date.now() - 3 * day) },
    { batchNumber: `QASOON-${tag}`, product: P._id, purchasePrice: 12, sellingPrice: 20, quantity: 6, availableQuantity: 6, expiryDate: new Date(Date.now() + 5 * day) },
    { batchNumber: `QALATER-${tag}`, product: P._id, purchasePrice: 12, sellingPrice: 20, quantity: 4, availableQuantity: 4, expiryDate: new Date(Date.now() + 120 * day) },
  ]);
  const search = `QASA${tag}`;
  const expired = await report({ stockType: 'expired', search });
  assert.deepEqual(expired.data.map((x) => x.batchNumber), [`QAEXP-${tag}`]);
  assert.equal(expired.data[0].expiryStatus, 'Expired');
  assert.equal(expired.data[0].quantity, 5);
  assert.ok(expired.data[0].daysLeft < 0);
  const soon = await report({ stockType: 'expiring', days: '30', search });
  assert.deepEqual(soon.data.map((x) => x.batchNumber), [`QASOON-${tag}`]);
  assert.equal(soon.data[0].expiryStatus, 'Critical');
  const both = await report({ stockType: 'expiry_all', days: '30', search });
  assert.equal(both.data.length, 2);
  const ymd = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const ranged = await report({ stockType: 'expiring', expFrom: ymd(Date.now() + 100 * day), expTo: ymd(Date.now() + 130 * day), search });
  assert.deepEqual(ranged.data.map((x) => x.batchNumber), [`QALATER-${tag}`], 'expiry date range');

  const [dash, alerts, allExpired, allSoon] = await Promise.all([dashboard(), stockAlertCounts(), report({ stockType: 'expired', limit: '1' }), report({ stockType: 'expiring', days: '30', limit: '1' })]);
  assert.equal(dash.cards.expiredBatches, allExpired.pagination.total);
  assert.equal(dash.cards.expiringBatches, allSoon.pagination.total);
  assert.equal(alerts.expired, allExpired.pagination.total, 'bell = page');
  assert.equal(alerts.expiring, allSoon.pagination.total);

  // A sale that empties a batch removes it from the expiry list.
  await Batch.updateOne({ batchNumber: `QAEXP-${tag}` }, { $set: { availableQuantity: 0 } });
  assert.equal((await report({ stockType: 'expired', search })).data.length, 0);
});

test('SA-04 exports: Low Stock and Expiry as Excel / PDF; stock movements with dates', async () => {
  let r = await download('/inventory/report/export?stockType=reorder&status=active&format=xlsx');
  assert.equal(r.status, 200);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.buf);
  const ws = wb.worksheets[0];
  const head = []; ws.eachRow((row) => { if (row.getCell(1).value === 'SKU') row.eachCell((c) => head.push(c.value)); });
  for (const h of ['Product', 'Current Stock', 'Minimum Stock', 'Shortfall', 'Status']) assert.ok(head.includes(h), h);
  r = await download('/inventory/report/export?stockType=expiry_all&days=30&format=pdf');
  assert.equal(r.status, 200);
  assert.equal(r.buf.subarray(0, 4).toString(), '%PDF');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  r = await download(`/inventory/ledger/export?direction=out&format=xlsx&search=QASA${tag}&from=${today}T00:00:00%2B05:30&to=${today}T23:59:59%2B05:30`);
  assert.equal(r.status, 200);
  const mw = new ExcelJS.Workbook(); await mw.xlsx.load(r.buf);
  let rows = 0; mw.worksheets[0].eachRow((row) => { if (String(row.getCell(2).value || '').startsWith('QA Alert Item')) rows += 1; });
  assert.equal(rows, 2, 'the sale and the damage today');
});

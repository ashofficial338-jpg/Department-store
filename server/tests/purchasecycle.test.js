// Purchase cycle (2026-12-01): PO (no stock) -> Purchase Invoice confirm (stock in) -> Purchase Return confirm
// (stock out); cancel / edit reverse correctly; A4 PDFs; Purchase & Stock reports.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, api, tokenFor, USERS, stockOf, verifiedVendor } from './helpers.js';
import Product from '../models/Product.js';
import Purchase from '../models/Purchase.js';
import InwardDC from '../models/InwardDC.js';
import InventoryTransaction from '../models/InventoryTransaction.js';

let base; let admin; let pm; let vendor;
const tag = Date.now().toString(36).toUpperCase();
const s = {};
const due = async () => (await api('GET', `/trade/ledger/vendor/${vendor}`, { token: admin })).body.data.closing;
const pdfOf = async (path) => {
  const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${admin}` } });
  return { status: r.status, type: r.headers.get('content-type'), head: Buffer.from(await r.arrayBuffer()).toString('latin1', 0, 5) };
};

before(async () => {
  base = await start();
  admin = await tokenFor(USERS.admin);
  pm = await tokenFor(USERS.purchaseManager);
  vendor = await verifiedVendor();
  s.P = (await Product.create({ name: `QA PC Oil ${tag}`, sku: `QAPCOIL${tag}`, sellingUnit: 'l', baseUnit: 'l', sellingPrice: 180 })).toObject();
});
after(stop);

test('PC-01 a PO never changes stock; confirming its invoice adds the received goods at once', async () => {
  const po = await api('POST', '/purchases', { token: pm, body: { vendor, items: [{ product: s.P._id, quantity: 20, unit: 'l', unitPrice: 150, gstRate: 5 }] } });
  assert.equal(po.status, 201, JSON.stringify(po.body));
  s.po = po.body.data._id;
  assert.equal(await stockOf(s.P._id), 0, 'PO: no stock');
  const before = await due();

  const inv = await api('POST', '/purchases/invoices', { token: pm, body: { purchaseId: s.po, items: [{ product: s.P._id, quantity: 12 }] } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  s.inv1 = inv.body.data._id;
  assert.equal(inv.body.data.status, 'received');
  assert.equal(await stockOf(s.P._id), 12, 'invoice confirm: stock in');
  assert.equal(inv.body.data.grandTotal, 1890);
  assert.equal(await due(), before + 1890);
  const dcs = await InwardDC.find({ purchaseInvoice: s.inv1 }).lean();
  assert.equal(dcs.length, 1, 'one inward movement linked to the invoice');
  assert.equal(String(dcs[0].purchase), s.po, 'and to the PO');
  assert.equal((await Purchase.findById(s.po).lean()).status, 'partially_invoiced');

  // Second (partial) delivery completes the order; viewing it again never adds stock twice.
  const inv2 = await api('POST', '/purchases/invoices', { token: pm, body: { purchaseId: s.po, items: [{ product: s.P._id, quantity: 8 }] } });
  assert.equal(inv2.status, 201);
  s.inv2 = inv2.body.data._id;
  assert.equal(await stockOf(s.P._id), 20);
  assert.equal((await Purchase.findById(s.po).lean()).status, 'invoiced');
  await api('GET', `/purchases/invoices/${s.inv2}`, { token: pm });
  assert.equal(await stockOf(s.P._id), 20);
  assert.equal((await api('POST', '/purchases/invoices', { token: pm, body: { purchaseId: s.po, items: [{ product: s.P._id, quantity: 1 }] } })).status, 400, 'nothing left to invoice');
});

test('PC-02 return confirm takes stock out at once, never beyond what is eligible; cancel puts everything back', async () => {
  const before = await due();
  const tooMany = await api('POST', '/purchases/returns', { token: pm, body: { purchaseInvoiceId: s.inv1, items: [{ product: s.P._id, quantity: 13 }] } });
  assert.equal(tooMany.status, 400);
  const r = await api('POST', '/purchases/returns', { token: pm, body: { purchaseInvoiceId: s.inv1, items: [{ product: s.P._id, quantity: 2, reason: 'leaking' }] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.dispatched, true, JSON.stringify(r.body));
  s.ret = r.body.data._id;
  assert.equal(await stockOf(s.P._id), 18);
  assert.equal(await due(), before - 315, '2 x 150 + 5% GST');
  const rest = await api('POST', '/purchases/returns', { token: pm, body: { purchaseInvoiceId: s.inv1, items: [{ product: s.P._id, quantity: 11 }] } });
  assert.equal(rest.status, 400, 'only 10 left eligible after the first return');

  assert.equal((await api('POST', `/purchases/returns/${s.ret}/cancel`, { token: pm })).status, 403, 'administrators only');
  const c = await api('POST', `/purchases/returns/${s.ret}/cancel`, { token: admin });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.data.status, 'cancelled');
  assert.equal(await stockOf(s.P._id), 20, 'stock back');
  assert.equal(await due(), before, 'supplier balance back');
  assert.equal((await api('POST', `/purchases/returns/${s.ret}/cancel`, { token: admin })).status, 400, 'once only');
});

test('PC-03 cancelling an invoice reverses its stock and frees the PO; editing re-posts with the net change', async () => {
  const before = await due();
  const c = await api('POST', `/purchases/invoices/${s.inv2}/cancel`, { token: admin });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(await stockOf(s.P._id), 12);
  assert.equal(await due(), before - 1260);
  const po = await Purchase.findById(s.po).lean();
  assert.equal(po.status, 'partially_invoiced', 'order can be invoiced again');
  assert.equal(po.items[0].invoicedQuantity, 12);

  const e = await api('PUT', `/purchases/invoices/${s.inv1}`, { token: admin, body: { items: [{ product: s.P._id, quantity: 15 }] } });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(await stockOf(s.P._id), 15, '12 reversed, 15 received');
  assert.equal(e.body.data.grandTotal, 2362.5);
  assert.equal((await Purchase.findById(s.po).lean()).items[0].invoicedQuantity, 15);
  s.inv1 = e.body.data._id;
  const moves = await InventoryTransaction.countDocuments({ product: s.P._id, type: 'inward_dc' });
  assert.equal(moves, 3, 'every confirmed receipt has exactly one inward movement');
});

test('PC-04 printable A4 PDFs for PO, invoice and return', async () => {
  for (const path of [`/purchases/print/order/${s.po}`, `/purchases/print/invoice/${s.inv1}`, `/purchases/print/return/${s.ret}`]) {
    const r = await pdfOf(path);
    assert.equal(r.status, 200, path);
    assert.match(r.type, /application\/pdf/);
    assert.equal(r.head, '%PDF-');
  }
  assert.equal((await pdfOf(`/purchases/print/bogus/${s.po}`)).status, 400);
});

test('PC-05 Purchase & Stock reports: every report, filters and the stock formula', async () => {
  for (const type of ['orders', 'invoices', 'returns', 'inward', 'stock', 'ledger', 'supplier', 'extra']) {
    const r = await api('GET', `/purchase-reports/${type}?product=${s.P._id}`, { token: admin });
    assert.equal(r.status, 200, `${type}: ${JSON.stringify(r.body)}`);
    assert.ok(Array.isArray(r.body.data.rows), type);
  }
  const st = (await api('GET', `/purchase-reports/stock?product=${s.P._id}`, { token: admin })).body.data.rows[0];
  assert.equal(st.available, 15);
  assert.equal(st.opening + st.inward + st.extra - st.returned - st.sales - st.otherOut, st.available, 'formula holds');
  const ledger = (await api('GET', `/purchase-reports/ledger?product=${s.P._id}`, { token: admin })).body.data;
  assert.equal(ledger.rows.at(-1).balance, 15);
  const pdf = await pdfOf(`/purchase-reports/supplier?format=pdf&vendor=${vendor}`);
  assert.equal(pdf.head, '%PDF-');
});

function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

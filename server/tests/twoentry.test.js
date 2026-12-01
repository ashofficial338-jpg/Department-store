// Two daily entries (2026-12-01): Purchase Entry (one step) and Billing (= Sales Entry). Every entry must update
// stock, balances, ledgers and reports at once; edit / cancel / return must adjust everything without duplicates.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, api, tokenFor, USERS, stockOf } from './helpers.js';
import Product from '../models/Product.js';
import Vendor from '../models/Vendor.js';
import Purchase from '../models/Purchase.js';
import PurchaseInvoice from '../models/PurchaseInvoice.js';
import InwardDC from '../models/InwardDC.js';
import Batch from '../models/Batch.js';
import LedgerEntry from '../models/LedgerEntry.js';
import Sale from '../models/Sale.js';
import Customer from '../models/Customer.js';

let admin; let cashier; let pm;
const tag = Date.now().toString(36).toUpperCase();
const s = {};

const vendorDue = async (id) => (await api('GET', `/trade/ledger/vendor/${id}`, { token: admin })).body.data.closing;
const customerDue = async (id) => (await Customer.findById(id).lean()).outstanding;

before(async () => {
  await start();
  admin = await tokenFor(USERS.admin);
  cashier = await tokenFor(USERS.cashier);
  pm = await tokenFor(USERS.purchaseManager || USERS.admin);
  // A brand-new supplier that nobody verified yet, and two products that are only names.
  s.vendor = (await Vendor.create({ name: `QA Two Entry Supplier ${tag}` }))._id;
  s.rice = (await api('POST', '/products', { token: admin, body: { name: `QA TE Rice ${tag}` } })).body.data;
  s.soap = (await api('POST', '/products', { token: admin, body: { name: `QA TE Soap ${tag}`, sellingPrice: 40, gstRate: 18 } })).body.data;
});
after(async () => {
  await Vendor.deleteOne({ _id: s.vendor });
  await stop();
});

test('TE-01 Purchase Entry: one save = order + invoice + inward DC; stock, batch, rate, supplier balance and ledger update', async () => {
  const body = {
    vendor: s.vendor, vendorInvoiceNumber: `SB-${tag}`,
    items: [
      { product: s.rice._id, quantity: 50, unit: 'kg', rate: 40, discountPercent: 5, gstRate: 5 }, // 50 x 38 = 1900 + 95 = 1995
      { product: s.soap._id, quantity: 24, unit: 'pcs', rate: 25 }, // 600
    ],
    payNow: { amount: 1000, method: 'cash' },
  };
  const r = await api('POST', '/purchases/entry', { token: pm, body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const inv = r.body.data;
  s.entry1 = inv._id;
  assert.equal(inv.entryType, 'entry');
  assert.equal(inv.status, 'received');
  assert.equal(inv.grandTotal, 2595);
  assert.equal(inv.items[0].unitPrice, 38, 'rate less 5% discount');
  assert.equal(inv.items[0].listPrice, 40);
  assert.equal(inv.amountPaid, 1000);
  assert.equal(inv.due, 1595);

  // Same records the step-by-step flow makes - so every report sees it.
  const po = await Purchase.findById(inv.purchase).lean();
  assert.equal(po.status, 'invoiced');
  assert.equal(po.invoicedAmount, 2595);
  assert.equal(po.amountPaid, 1000);
  const dc = await InwardDC.findOne({ purchaseInvoice: inv._id }).lean();
  assert.equal(dc.status, 'completed');
  assert.ok(dc.stockPosted);
  assert.equal(await Batch.countDocuments({ _id: { $in: dc.items.map((l) => l.batch) } }), 2, 'a batch per line');

  // Stock in, name-only rice became a kg product, purchase rate remembered.
  assert.equal(await stockOf(s.rice._id), 50);
  assert.equal(await stockOf(s.soap._id), 24);
  const rice = await Product.findById(s.rice._id).lean();
  assert.equal(rice.baseUnit, 'kg');
  assert.equal(rice.purchasePrice, 38);
  assert.equal(String(rice.primaryVendor), String(s.vendor));

  assert.equal(await vendorDue(s.vendor), 1595, 'supplier balance = total - paid');
  const ledger = await LedgerEntry.find({ referenceId: inv._id }).lean();
  assert.ok(ledger.some((e) => /^Purchase /.test(e.narration)), 'purchase posted to accounts');

  // Duplicate supplier bill number and over-payment are refused; nothing changes.
  assert.equal((await api('POST', '/purchases/entry', { token: pm, body })).status, 400, 'same supplier bill twice');
  const over = await api('POST', '/purchases/entry', { token: pm, body: { vendor: s.vendor, items: [{ product: s.soap._id, quantity: 1, unit: 'pcs', rate: 10 }], payNow: { amount: 50 } } });
  assert.equal(over.status, 400);
  assert.equal(await stockOf(s.soap._id), 24, 'refused entry left stock alone');

  // Purchase Analysis reads it like any purchase.
  const pa = await api('GET', `/purchase-analysis/lines?product=${s.rice._id}`, { token: admin });
  assert.equal(pa.body.totals.lines, 1);

  // A rejected supplier is still blocked.
  const bad = await Vendor.create({ name: `QA Rejected ${tag}`, verificationStatus: 'rejected' });
  assert.equal((await api('POST', '/purchases/entry', { token: pm, body: { vendor: bad._id, items: [{ product: s.soap._id, quantity: 1, unit: 'pcs' }] } })).status, 400);
  await Vendor.deleteOne({ _id: bad._id });
});

test('TE-02 Billing = Sales Entry: stock down, customer balance up, typed rate and bill discount; short stock refused', async () => {
  const r = await api('POST', '/sales/simple', {
    token: cashier,
    body: {
      items: [
        { product: s.rice._id, quantity: 2.5, unit: 'kg', rate: 60, rateUnit: 'kg' }, // 150 (no price in master)
        { product: s.soap._id, quantity: 4, unit: 'pcs' }, // catalogue 4 x 40 = 160
        { product: s.soap._id, quantity: 2, unit: 'pcs', rate: 35 }, // typed: 70
      ],
      billDiscount: 38, // spread: 150/380, 160/380, 70/380
      amountReceived: 200, newCustomer: { name: `QA TE Customer ${tag}` },
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const sale = r.body.data;
  s.sale = sale._id;
  s.customer = sale.customer;
  assert.deepEqual(sale.items.map((i) => i.billDiscount), [15, 16, 7]);
  assert.deepEqual(sale.items.map((i) => i.taxableAmount), [135, 144, 63]);
  assert.equal(sale.items[2].rateEdited, true);
  assert.equal(sale.items[2].listPrice, 40);
  assert.equal(sale.items[1].rateEdited, false);
  // GST: rice 0%, soap 18% on 144 + 63 = 207 -> 37.26
  assert.equal(sale.taxAmount, 37.26);
  assert.equal(sale.grandTotal, 379.26);
  assert.equal(sale.billDiscount, 38);
  assert.equal(await stockOf(s.rice._id), 47.5);
  assert.equal(await stockOf(s.soap._id), 18);
  assert.equal(await customerDue(s.customer), 179.26, 'unpaid part on the customer account');

  // No second "sales" entry: the bill is the sale everywhere.
  const list = await api('GET', `/sales?search=${encodeURIComponent(sale.invoiceNumber)}`, { token: admin });
  assert.equal(list.body.data.length, 1);
  const summary = await api('GET', '/trade/summary', { token: admin });
  assert.equal(summary.status, 200, JSON.stringify(summary.body));

  const short = await api('POST', '/sales/simple', { token: cashier, body: { items: [{ product: s.soap._id, quantity: 19, unit: 'pcs' }] } });
  assert.equal(short.status, 400);
  assert.match(short.body.message, /Only 18/);
  const never = await api('POST', '/products', { token: admin, body: { name: `QA TE Never Bought ${tag}`, sellingPrice: 10 } });
  const none = await api('POST', '/sales/simple', { token: cashier, body: { items: [{ product: never.body.data._id, quantity: 1, unit: 'pcs' }] } });
  assert.equal(none.status, 400);
  assert.match(none.body.message, /out of stock/);
  assert.equal((await api('POST', '/sales/simple', { token: cashier, body: { items: [{ product: s.soap._id, quantity: 1, unit: 'pcs' }], billDiscount: 1000 } })).status, 400, 'discount above the bill');
});

test('TE-03 editing a bill (admin) replaces it: old cancelled, stock and customer balance net out', async () => {
  const edited = {
    replaces: s.sale, customer: s.customer, amountReceived: 0,
    items: [{ product: s.rice._id, quantity: 1, unit: 'kg', rate: 60, rateUnit: 'kg' }, { product: s.soap._id, quantity: 20, unit: 'pcs' }],
  };
  assert.equal((await api('POST', '/sales/simple', { token: cashier, body: edited })).status, 403, 'cashiers cannot edit saved bills');
  // 20 soaps: 18 on hand + 6 the old bill took back = 24, so it is allowed.
  const r = await api('POST', '/sales/simple', { token: admin, body: edited });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const old = await Sale.findById(s.sale).lean();
  assert.equal(old.status, 'cancelled');
  assert.equal(String(old.replacedBy), r.body.data._id);
  assert.equal(String(r.body.data.replaces), s.sale);
  assert.equal(await stockOf(s.rice._id), 49, '50 - 1');
  assert.equal(await stockOf(s.soap._id), 4, '24 - 20');
  assert.equal(await customerDue(s.customer), r.body.data.grandTotal, 'only the new bill is owed');
  s.sale2 = r.body.data._id;
  assert.equal((await api('POST', '/sales/simple', { token: admin, body: { ...edited, replaces: s.sale } })).status, 400, 'a cancelled bill cannot be edited again');
});

test('TE-04 editing a Purchase Entry re-posts it: stock nets out, payments carry over, totals below paid refused', async () => {
  const lines = (riceQty, soapQty) => [
    { product: s.rice._id, quantity: riceQty, unit: 'kg', rate: 40, discountPercent: 5, gstRate: 5 },
    { product: s.soap._id, quantity: soapQty, unit: 'pcs', rate: 25 },
  ];
  assert.equal((await api('PUT', `/purchases/entry/${s.entry1}`, { token: cashier, body: { vendor: s.vendor, items: lines(50, 24) } })).status, 403);
  const low = await api('PUT', `/purchases/entry/${s.entry1}`, { token: admin, body: { vendor: s.vendor, items: [{ product: s.soap._id, quantity: 1, unit: 'pcs', rate: 25 }] } });
  assert.equal(low.status, 400, 'new total below the 1000 already paid');
  // Soap down to 10: 20 were sold, 4 left; taking 24 out and 10 in needs 14 > 4 on hand -> refused.
  const sold = await api('PUT', `/purchases/entry/${s.entry1}`, { token: admin, body: { vendor: s.vendor, items: lines(50, 10) } });
  assert.equal(sold.status, 400);
  assert.match(sold.body.message, /has been sold/);

  const r = await api('PUT', `/purchases/entry/${s.entry1}`, { token: admin, body: { vendor: s.vendor, vendorInvoiceNumber: `SB-${tag}`, items: lines(60, 30) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fresh = r.body.data;
  assert.equal(fresh.grandTotal, round2(60 * 38 * 1.05 + 30 * 25));
  assert.equal(fresh.amountPaid, 1000, 'payment carried over');
  const old = await PurchaseInvoice.findById(s.entry1).lean();
  assert.equal(old.status, 'cancelled');
  assert.equal(String(old.replacedBy), fresh._id);
  assert.equal((await Purchase.findById(old.purchase).lean()).status, 'cancelled');
  assert.equal((await InwardDC.findOne({ purchaseInvoice: old._id }).lean()).status, 'cancelled');
  assert.equal(await stockOf(s.rice._id), 59, '49 + 10 more');
  assert.equal(await stockOf(s.soap._id), 10, '4 + 6 more');
  assert.equal(await vendorDue(s.vendor), round2(fresh.grandTotal - 1000), 'supplier balance follows the new total');
  const pa = await api('GET', `/purchase-analysis/lines?product=${s.rice._id}`, { token: admin });
  assert.equal(pa.body.totals.lines, 1, 'reports count the purchase once');
  s.entry2 = fresh._id;
});

test('TE-05 return from a purchase: debit note + goods out of stock in one step', async () => {
  const before = await vendorDue(s.vendor);
  const r = await api('POST', `/purchases/entry/${s.entry2}/return`, { token: pm, body: { items: [{ product: s.soap._id, quantity: 5 }] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.dispatched, true, JSON.stringify(r.body));
  assert.equal(await stockOf(s.soap._id), 5);
  assert.equal(await vendorDue(s.vendor), round2(before - 125), 'supplier balance less the returned value');
  assert.equal((await api('POST', `/purchases/entry/${s.entry2}/cancel`, { token: admin })).status, 400, 'returned purchases cannot be cancelled');
});

test('TE-06 cancelling a Purchase Entry reverses stock, supplier balance and accounts; blocked when paid or sold', async () => {
  const product = (await api('POST', '/products', { token: admin, body: { name: `QA TE Oil ${tag}` } })).body.data;
  const before = await vendorDue(s.vendor);
  const e = await api('POST', '/purchases/entry', { token: pm, body: { vendor: s.vendor, items: [{ product: product._id, quantity: 10, unit: 'l', rate: 150 }] } });
  assert.equal(e.status, 201, JSON.stringify(e.body));
  assert.equal(await stockOf(product._id), 10);
  assert.equal(await vendorDue(s.vendor), round2(before + 1500));
  assert.equal((await api('POST', `/purchases/entry/${e.body.data._id}/cancel`, { token: pm })).status, 403, 'administrators only');

  const sale = await api('POST', '/sales/simple', { token: cashier, body: { items: [{ product: product._id, quantity: 2, unit: 'l', rate: 180, rateUnit: 'l' }] } });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  const blocked = await api('POST', `/purchases/entry/${e.body.data._id}/cancel`, { token: admin });
  assert.equal(blocked.status, 400, 'its stock was partly sold');
  await api('POST', `/sales/${sale.body.data._id}/cancel`, { token: admin });

  const ok = await api('POST', `/purchases/entry/${e.body.data._id}/cancel`, { token: admin, body: { reason: 'entered twice' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(await stockOf(product._id), 0);
  assert.equal(await vendorDue(s.vendor), before, 'supplier balance back where it was');
  const ledger = await LedgerEntry.find({ referenceId: e.body.data._id }).lean();
  const net = ledger.reduce((t, x) => t + (x.entryType === 'debit' ? x.amount : -x.amount), 0);
  assert.equal(round2(net), 0, 'accounts reversed');
  assert.equal((await api('POST', `/purchases/entry/${e.body.data._id}/cancel`, { token: admin })).status, 400, 'once only');

  // Paid purchases are edited, not cancelled.
  assert.equal((await api('POST', `/purchases/entry/${s.entry2}/cancel`, { token: admin })).status, 400);
});

function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

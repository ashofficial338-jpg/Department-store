// Business documents (2026-12-02): Purchase Order, Purchase Invoice, Sales Invoice and Sales Return each have their own
// A4 template (PDF = what Print shows) and an Excel export whose formulas reproduce the saved figures.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { start, stop, api, tokenFor, USERS, verifiedVendor, stockedProduct } from './helpers.js';
import Purchase from '../models/Purchase.js';
import PurchaseInvoice from '../models/PurchaseInvoice.js';
import Sale from '../models/Sale.js';
import SalesReturn from '../models/SalesReturn.js';
import PurchaseReturn from '../models/PurchaseReturn.js';
import { amountInWords } from '../utils/docs/kit.js';

let base; let admin; let shopName;
const ids = {};

const fetchDoc = async (path) => {
  const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${admin}` } });
  return { status: r.status, type: r.headers.get('content-type'), disposition: r.headers.get('content-disposition'), buf: Buffer.from(await r.arrayBuffer()) };
};
const workbook = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); return wb; };
// The value cell next to a label in the totals block (label in the column before the value).
function totalOf(ws, label) {
  let found;
  ws.eachRow((row) => row.eachCell((cell, col) => { if (cell.value === label) found = row.getCell(col + 1).value; }));
  return found && typeof found === 'object' && 'formula' in found ? found.result : found;
}
const PATHS = {
  'purchase-order': (id) => `/purchases/print/order/${id}`,
  'purchase-invoice': (id) => `/purchases/print/invoice/${id}`,
  'sales-invoice': (id) => `/sales/print/invoice/${id}`,
  'sales-return': (id) => `/sales/print/return/${id}`,
};

before(async () => {
  base = await start();
  admin = await tokenFor(USERS.admin);
  shopName = (await api('GET', '/settings/brand')).body.data.shopName;
  ids['purchase-order'] = (await Purchase.findOne({ 'items.1': { $exists: true } }).sort({ createdAt: -1 }).lean())?._id;
  ids['purchase-invoice'] = (await PurchaseInvoice.findOne({ status: { $ne: 'cancelled' } }).sort({ createdAt: -1 }).lean())?._id;
  ids['sales-invoice'] = (await Sale.findOne({ status: 'completed', taxAmount: { $gt: 0 } }).sort({ createdAt: -1 }).lean())?._id;
  ids['sales-return'] = (await SalesReturn.findOne().sort({ createdAt: -1 }).lean())?._id;
  for (const [k, v] of Object.entries(ids)) assert.ok(v, `QA database needs a ${k}`);
});
after(stop);

test('DOC-01 amount in words (Indian numbering)', () => {
  assert.equal(amountInWords(1746), 'Rupees One Thousand Seven Hundred Forty Six Only');
  assert.equal(amountInWords(1234567.5), 'Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Fifty Paise Only');
  assert.equal(amountInWords(20000000), 'Rupees Two Crore Only');
  assert.equal(amountInWords(0.75), 'Rupees Zero and Seventy Five Paise Only');
});

test('DOC-02 every document prints as an A4 PDF carrying the shop name (inline for preview, attachment on download)', async () => {
  for (const [type, id] of Object.entries(ids)) {
    const r = await fetchDoc(PATHS[type](id));
    assert.equal(r.status, 200, type);
    assert.equal(r.type, 'application/pdf');
    assert.equal(r.buf.subarray(0, 4).toString(), '%PDF', type);
    assert.match(r.disposition, /^inline/);
    assert.ok(r.buf.toString('latin1').includes('/MediaBox [0 0 595.28 841.89]'), `${type} is A4`);
    assert.ok(r.buf.toString('latin1').includes(`(${shopName})`), `${type} author = shop name`);
    const d = await fetchDoc(`${PATHS[type](id)}?download=1`);
    assert.match(d.disposition, /^attachment; filename="[a-z0-9-]+\.pdf"/);
  }
});

test('DOC-03 each document has its own layout (not one generic template)', async () => {
  const titles = { 'purchase-order': 'PURCHASE ORDER', 'purchase-invoice': 'PURCHASE INVOICE', 'sales-invoice': 'INVOICE', 'sales-return': 'SALES RETURN' };
  const sizes = new Set();
  for (const [type, id] of Object.entries(ids)) {
    const wb = await workbook((await fetchDoc(`${PATHS[type](id)}?format=xlsx`)).buf);
    const ws = wb.worksheets[0];
    const band = [];
    ws.eachRow((row) => row.eachCell((c) => { if (typeof c.value === 'string' && c.value.includes(titles[type])) band.push(c.value); }));
    assert.ok(band.length, `${type} title band`);
    sizes.add(ws.columnCount);
  }
  assert.ok(sizes.size >= 3, 'different column structures per document');
});

test('DOC-04 Excel exports: shop details, structured table, formulas that equal the saved totals', async () => {
  // Purchase Order
  const po = await Purchase.findById(ids['purchase-order']).lean();
  let wb = await workbook((await fetchDoc(`${PATHS['purchase-order'](po._id)}?format=xlsx`)).buf);
  let ws = wb.getWorksheet('Purchase Order');
  assert.equal(wb.creator, shopName);
  assert.equal(ws.getCell('A1').value, shopName);
  assert.equal(totalOf(ws, 'Grand total'), po.grandTotal);
  assert.equal(totalOf(ws, 'Taxable value'), po.subtotal);
  let formulas = 0;
  ws.eachRow((row) => row.eachCell((c) => { if (c.formula) formulas += 1; }));
  assert.ok(formulas >= po.items.length * 3, 'line + total formulas');
  assert.ok(ws.pageSetup.printTitlesRow, 'table heading repeats on every printed page');
  assert.equal(ws.pageSetup.paperSize, 9, 'A4');

  // Purchase Invoice + Payments sheet
  const inv = await PurchaseInvoice.findById(ids['purchase-invoice']).lean();
  wb = await workbook((await fetchDoc(`${PATHS['purchase-invoice'](inv._id)}?format=xlsx`)).buf);
  ws = wb.getWorksheet('Purchase Invoice');
  assert.equal(totalOf(ws, 'Invoice total'), inv.grandTotal);
  assert.ok(wb.getWorksheet('Payments'));
  assert.ok(['Paid', 'Partially Paid', 'Unpaid', 'Cancelled'].includes(totalOf(ws, 'Payment status')));

  // Sales Invoice + GST summary
  const sale = await Sale.findById(ids['sales-invoice']).lean();
  wb = await workbook((await fetchDoc(`${PATHS['sales-invoice'](sale._id)}?format=xlsx`)).buf);
  ws = wb.getWorksheet('Tax Invoice');
  assert.equal(totalOf(ws, 'Grand total'), sale.grandTotal);
  assert.equal(totalOf(ws, 'Total GST'), sale.taxAmount);
  assert.ok(wb.getWorksheet('GST Summary'));
  const header = []; ws.eachRow((row) => { if (row.getCell(1).value === '#') row.eachCell((c) => header.push(c.value)); });
  for (const h of ['SKU', 'Barcode', 'Qty', 'Rate', 'Discount', 'GST %', 'Amount']) assert.ok(header.includes(h), `sales invoice column ${h}`);

  // Sales Return
  const ret = await SalesReturn.findById(ids['sales-return']).lean();
  wb = await workbook((await fetchDoc(`${PATHS['sales-return'](ret._id)}?format=xlsx`)).buf);
  ws = wb.getWorksheet('Sales Return');
  assert.equal(totalOf(ws, 'TOTAL REFUND AMOUNT'), ret.totalRefund);
  const rh = []; ws.eachRow((row) => { if (row.getCell(1).value === '#') row.eachCell((c) => rh.push(c.value)); });
  for (const h of ['Qty returned', 'Reason', 'Condition', 'Refund amount']) assert.ok(rh.includes(h), `sales return column ${h}`);
});

test('DOC-05 bad requests and old document kinds', async () => {
  assert.equal((await fetchDoc('/sales/print/invoice/not-an-id')).status, 400);
  assert.equal((await fetchDoc('/sales/print/invoice/6a0000000000000000000000')).status, 404);
  assert.equal((await fetchDoc(`/sales/print/invoice/${ids['sales-invoice']}?format=csv`)).status, 400);
  const r = await fetch(`${base}/sales/print/invoice/${ids['sales-invoice']}`);
  assert.equal(r.status, 401, 'login required');
  const pr = await PurchaseReturn.findOne().lean();
  if (pr) {
    assert.equal((await fetchDoc(`/purchases/print/return/${pr._id}`)).status, 200, 'purchase return PDF unchanged');
    assert.equal((await fetchDoc(`/purchases/print/return/${pr._id}?format=xlsx`)).status, 400);
  }
});

test('DOC-06 Purchase Order delivery date is saved and printed; Settings phone / email print on documents', async () => {
  const orig = (await api('GET', '/settings', { token: admin })).body.data;
  try {
    await api('PUT', '/settings', { token: admin, body: { phone: '9840099999', email: 'shop@example.com' } });
    const po = await Purchase.findById(ids['purchase-order']).lean();
    const wb = await workbook((await fetchDoc(`${PATHS['purchase-order'](po._id)}?format=xlsx`)).buf);
    const ws = wb.getWorksheet('Purchase Order');
    const top = [ws.getCell('A2').value, ws.getCell('A3').value, ws.getCell('A4').value].join(' ');
    assert.match(top, /9840099999/);
    assert.match(top, /shop@example\.com/);
  } finally {
    await api('PUT', '/settings', { token: admin, body: { phone: orig.phone || '', email: orig.email || '' } });
  }
  const vendor = await verifiedVendor();
  const { product } = await stockedProduct(1);
  const items = [{ product: product._id, quantity: 2, unitPrice: 10, gstRate: 5 }];
  assert.equal((await api('POST', '/purchases', { token: admin, body: { vendor, items, expectedDeliveryDate: 'soon' } })).status, 400, 'invalid delivery date');
  const created = await api('POST', '/purchases', { token: admin, body: { vendor, items, expectedDeliveryDate: '2026-12-20' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data._id;
  assert.equal(new Date((await Purchase.findById(id).lean()).expectedDeliveryDate).toISOString().slice(0, 10), '2026-12-20');
  const ws = (await workbook((await fetchDoc(`${PATHS['purchase-order'](id)}?format=xlsx`)).buf)).getWorksheet('Purchase Order');
  let printed = false;
  ws.eachRow((row) => row.eachCell((c) => { if (c.value === '20 Dec 2026') printed = true; }));
  assert.ok(printed, 'delivery date on the document');
  assert.equal(totalOf(ws, 'Grand total'), 21, '2 x 10 + 5% GST');
  await api('POST', `/purchases/${id}/cancel`, { token: admin, body: { reason: 'QA document test' } });
});

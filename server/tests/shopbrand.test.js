// Shop Name / Short Name (Settings > System Settings) is the single source of the shop's name: the sign-in page,
// app shell, receipts, PDFs, Excel files and reports all read it at the moment they are produced.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { start, stop, api, tokenFor, USERS } from './helpers.js';
import { monogram, shopBrand } from '../utils/shopBrand.js';

let base; let admin; let cashier; let original;
const tag = Date.now().toString(36).toUpperCase();

const download = async (path) => {
  const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${admin}` } });
  return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) };
};
const creatorOf = async (path) => {
  const { status, buf } = await download(path);
  assert.equal(status, 200, path);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  return wb.creator;
};

before(async () => {
  base = await start();
  admin = await tokenFor(USERS.admin);
  cashier = await tokenFor(USERS.cashier);
  const s = (await api('GET', '/settings', { token: admin })).body.data;
  original = { companyName: s.companyName, shortName: s.shortName || '' };
});
after(async () => {
  await api('PUT', '/settings', { token: admin, body: original });
  await stop();
});

test('SB-01 helpers: monogram and Short Name fallback', () => {
  assert.equal(monogram('ARKA MART'), 'AM');
  assert.equal(monogram('Sri Lakshmi Stores'), 'SL');
  assert.equal(monogram('am'), 'AM');
  assert.equal(monogram('Kumaran'), 'K');
  assert.equal(monogram(''), '');
  assert.deepEqual(shopBrand({ companyName: ' Kumaran Stores ', shortName: '' }), { name: 'Kumaran Stores', shortName: 'Kumaran Stores' });
  assert.deepEqual(shopBrand({ companyName: 'Kumaran Stores', shortName: 'KS' }), { name: 'Kumaran Stores', shortName: 'KS' });
  assert.ok(shopBrand(null).name, 'a database with no settings still has a name');
});

test('SB-02 /settings/brand is readable without signing in (login page shows the name)', async () => {
  const r = await api('GET', '/settings/brand');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.shopName, original.companyName);
  assert.ok(r.body.data.shortName);
  assert.deepEqual(Object.keys(r.body.data).sort(), ['shopName', 'shortName'], 'exposes the name only, no other settings');
});

test('SB-03 Shop Name is required, Short Name max 20, only admins change them', async () => {
  assert.equal((await api('PUT', '/settings', { token: admin, body: { companyName: '   ' } })).status, 400);
  assert.equal((await api('PUT', '/settings', { token: admin, body: { shortName: 'X'.repeat(21) } })).status, 400);
  assert.equal((await api('PUT', '/settings', { token: cashier, body: { companyName: 'Hijack' } })).status, 403);
  assert.equal((await api('GET', '/settings/brand')).body.data.shopName, original.companyName, 'rejected saves change nothing');
});

test('SB-04 a rename shows up straight away on the brand endpoint and in downloaded files', async () => {
  const name = `QA Kumaran Stores ${tag}`;
  const saved = await api('PUT', '/settings', { token: admin, body: { companyName: name, shortName: '' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  let b = (await api('GET', '/settings/brand')).body.data;
  assert.deepEqual(b, { shopName: name, shortName: name }, 'blank Short Name falls back to Shop Name');

  assert.equal(await creatorOf('/inventory/report/export?format=xlsx'), name, 'stock report Excel');
  assert.equal(await creatorOf('/excel-import/purchase/template'), name, 'Excel import template');
  const pdf = await download('/inventory/report/export?format=pdf');
  assert.equal(pdf.status, 200);
  assert.equal(pdf.buf.subarray(0, 4).toString(), '%PDF');

  await api('PUT', '/settings', { token: admin, body: { shortName: 'QAKS' } });
  b = (await api('GET', '/settings/brand')).body.data;
  assert.deepEqual(b, { shopName: name, shortName: 'QAKS' });
});

test('SB-05 purchase document PDFs carry the current Shop Name', async () => {
  const { default: PurchaseOrder } = await import('../models/Purchase.js');
  const po = await PurchaseOrder.findOne().select('_id').lean();
  if (!po) return; // QA database has no purchase orders: nothing to print
  const name = `QA Print Name ${tag}`;
  await api('PUT', '/settings', { token: admin, body: { companyName: name } });
  const { status, buf } = await download(`/purchases/print/order/${po._id}`);
  assert.equal(status, 200);
  assert.ok(buf.toString('latin1').includes(`(${name})`), 'PDF author is the Shop Name');
});

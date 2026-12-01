import mongoose from 'mongoose';
import Purchase from '../models/Purchase.js';
import PurchaseInvoice from '../models/PurchaseInvoice.js';
import PurchaseReturn from '../models/PurchaseReturn.js';
import InwardDC from '../models/InwardDC.js';
import OutwardDC from '../models/OutwardDC.js';
import Product from '../models/Product.js';
import Inventory from '../models/Inventory.js';
import Batch from '../models/Batch.js';
import Payment from '../models/Payment.js';
import LedgerEntry from '../models/LedgerEntry.js';
import InventoryTransaction from '../models/InventoryTransaction.js';
import ApiError from '../utils/ApiError.js';
import catchAsync from '../utils/catchAsync.js';
import recordAudit from '../utils/audit.js';
import { generateDocNumber } from '../utils/docNumber.js';
import { round2 } from '../utils/gstCalculator.js';
import { postLedgerPair } from '../utils/ledger.js';
import { requireId, number, oneOf } from '../utils/validate.js';
import { mainStoreId } from '../utils/storeGuard.js';
import { requireFields } from '../utils/fieldRules.js';
import { invoiceDue } from '../utils/payables.js';
import { unitMap, normCode, productUnits, convert, round } from '../utils/units.js';
import { loadCustomUnits } from './productController.js';
import { recordInventoryTransaction, applyStockDelta } from './inventoryController.js';
import {
  buildPurchaseItems, purchasableVendor, lineUom, payInvoice, VENDOR_PAY_METHODS, createPurchaseReturnDoc,
  createPurchaseInvoiceDoc, computeItemTotals,
} from './purchaseController.js';
import { bookInwardLine, takeStock, createOutwardDCDoc, submitOutwardDCDoc } from './dcController.js';
import { lineKey, findLine } from '../utils/lineMatch.js';

// ---------- Purchase Entry (one step) ----------
// The daily purchase screen: supplier + products + quantity + rate (+ discount %, GST %) + amount paid -> Save.
// One save creates, together, the same three documents the step-by-step screens create (an approved Purchase
// Order, its Purchase Invoice and a submitted Inward DC), so stock, batches, supplier balance, ledgers, purchase
// rates and every report update at once and read the same records as before. Nothing is entered twice.
// An entry can be edited (re-posted: old one cancelled, new one saved, payments carried over) or cancelled by an
// administrator, as long as its stock has not been sold and nothing was returned against it.

const blank = (v) => v === '' || v === null || v === undefined;
const toBase = (qty, line) => round(qty * (line?.baseFactor || 1), 6);

// A product that was only ever a name (no units set, no stock, no price) takes the unit it is first bought in
// - e.g. rice bought in kg becomes a kg product - so it can be billed and stocked in that unit.
export async function adoptUnits(items, units) {
  for (const it of items) {
    if (!it?.unit || !mongoose.isValidObjectId(it.product)) continue;
    const code = normCode(it.unit);
    const u = units.get(code);
    if (!u || !['mass', 'volume', 'length'].includes(u.family)) continue;
    const p = await Product.findById(it.product).select('sellingUnit baseUnit unit sellingPrice unitPrices').lean();
    if (!p || p.sellingUnit || p.baseUnit || p.sellingPrice > 0 || (p.unitPrices || []).length) continue;
    const legacy = normCode(p.unit);
    if (legacy && legacy !== 'pcs' && units.has(legacy)) continue;
    if (await Inventory.exists({ product: p._id, currentStock: { $ne: 0 } })) continue;
    await Product.updateOne({ _id: p._id }, { $set: { sellingUnit: code, baseUnit: code, purchaseUnit: code } });
  }
}

// Validates everything a Purchase Entry needs before anything is written.
export async function prepareEntry(body = {}, { replacing } = {}) {
  const vendor = await purchasableVendor(body.vendor);
  const { items } = body;
  if (!Array.isArray(items) || !items.length) throw new ApiError(400, 'Add at least one product to the purchase.');
  const units = unitMap(await loadCustomUnits());
  await adoptUnits(items, units);
  // Rate typed per unit, less the line discount % = the cost per unit that flows to the invoice and batches.
  const priced = items.map((i) => {
    const rate = blank(i?.rate ?? i?.unitPrice) ? 0 : number(i.rate ?? i.unitPrice, 'Purchase rate', { min: 0, max: 10000000 });
    const discountPercent = blank(i?.discountPercent) ? 0 : number(i.discountPercent, 'Discount %', { min: 0, max: 100 });
    return { ...i, unitPrice: round(rate * (1 - discountPercent / 100), 4), listPrice: rate, discountPercent };
  });
  const built = await buildPurchaseItems(priced);

  const vendorInvoiceNumber = body.vendorInvoiceNumber ? String(body.vendorInvoiceNumber).trim().slice(0, 60) : undefined;
  const notes = body.notes ? String(body.notes).slice(0, 500) : undefined;
  await requireFields('purchaseInvoice', { vendorInvoiceNumber, notes });
  if (vendorInvoiceNumber && await PurchaseInvoice.exists({
    vendor: vendor._id, vendorInvoiceNumber, status: { $ne: 'cancelled' }, ...(replacing ? { _id: { $ne: replacing } } : {}),
  })) {
    throw new ApiError(400, `Supplier bill ${vendorInvoiceNumber} has already been entered for ${vendor.name}.`);
  }
  const invoiceDate = body.invoiceDate ? new Date(body.invoiceDate) : new Date();
  if (Number.isNaN(invoiceDate.getTime())) throw new ApiError(400, 'Bill date is not a valid date.');

  let payNow = null;
  if (body.payNow && Number(body.payNow.amount) > 0) {
    payNow = { amount: round2(number(body.payNow.amount, 'Amount paid')), method: body.payNow.method || 'cash' };
    oneOf(payNow.method, VENDOR_PAY_METHODS, 'Payment method');
  }
  return { vendor, built, vendorInvoiceNumber, notes, invoiceDate, payNow, units };
}

// Stock (in the product's base unit) a set of lines brings in, per product.
function stockByProduct(lines, qtyKey = 'quantity') {
  const m = new Map();
  for (const l of lines) {
    const id = String(l.product?._id || l.product);
    m.set(id, round((m.get(id) || 0) + toBase(l[qtyKey] || 0, l), 6));
  }
  return m;
}

// The stock an entry brought in must still be on hand to take it back out (net of what a replacement adds).
async function assertStockLeft(removing, adding = new Map()) {
  const central = await mainStoreId();
  for (const [id, qty] of removing) {
    const need = round(qty - (adding.get(id) || 0), 6);
    if (need <= 0) continue;
    const inv = await Inventory.findOne({ product: id, store: central }).select('currentStock').lean();
    const have = inv?.currentStock || 0;
    if (have + 1e-9 < need) {
      const p = await Product.findById(id).select('name sellingUnit baseUnit unit').lean();
      const unit = productUnits(p, unitMap(await loadCustomUnits())).baseUnit;
      throw new ApiError(400, `${p?.name || 'An item'}: ${round(need, 3)} ${unit} would have to come out of stock, but only ${round(have, 3)} ${unit} is left (the rest has been sold). Use a Purchase Return for what is left instead.`);
    }
  }
}

// Last purchase rate per selling unit on the product (Product Master "purchase price"), and its supplier.
export async function rememberPurchaseRates(lines, vendorId, units) {
  for (const l of lines) {
    const p = await Product.findById(l.product).select('sellingUnit baseUnit unit packUnit packQuantity packQuantityUnit conversions primaryVendor').lean();
    if (!p) continue;
    const set = {};
    try {
      const { sellingUnit, baseUnit } = productUnits(p, units);
      const perBase = (l.unitPrice || 0) / (l.baseFactor || 1);
      const rate = round(perBase * convert(1, sellingUnit, baseUnit, units, p), 2);
      if (rate > 0) set.purchasePrice = rate;
    } catch { /* units do not convert: keep the old rate */ }
    if (!p.primaryVendor && vendorId) set.primaryVendor = vendorId;
    if (Object.keys(set).length) await Product.updateOne({ _id: p._id }, { $set: set });
  }
}

// Writes the order, invoice and inward DC, books the stock and the purchase ledger. Undoes its own writes on failure.
export async function postEntry(req, prep, { replaces } = {}) {
  const { vendor, built, vendorInvoiceNumber, notes, invoiceDate, units } = prep;
  const now = new Date();
  const central = await mainStoreId();
  const created = {};
  const booked = [];
  try {
    const [poNumber, invoiceNumber, docNumber] = [
      await generateDocNumber('purchase'), await generateDocNumber('purchaseInvoice'), await generateDocNumber('inwardDC'),
    ];
    created.purchase = await Purchase.create({
      poNumber, vendor: vendor._id, store: central, ...built,
      items: built.items.map((l) => ({ ...l, invoicedQuantity: l.quantity, receivedQuantity: l.quantity })),
      invoicedAmount: built.grandTotal, status: 'invoiced', entryType: 'entry',
      invoiceNumber: vendorInvoiceNumber || invoiceNumber, notes,
      orderedBy: req.user._id, approvedBy: req.user._id, approvedAt: now,
    });
    created.invoice = await PurchaseInvoice.create({
      invoiceNumber, vendorInvoiceNumber, invoiceDate, purchase: created.purchase._id, poNumber, vendor: vendor._id,
      items: built.items.map((l) => ({
        product: l.product, brand: l.brand, quantity: l.quantity, ...lineUom(l), unitPrice: l.unitPrice,
        listPrice: l.listPrice, discountPercent: l.discountPercent || 0, gstRate: l.gstRate || 0,
        taxableAmount: l.taxableAmount, taxAmount: l.taxAmount, totalAmount: l.totalAmount,
        batchNumber: l.batchNumber, manufacturingDate: l.manufacturingDate, expiryDate: l.expiryDate,
        receivedQuantity: l.quantity, returnedQuantity: 0,
      })),
      subtotal: built.subtotal, taxAmount: built.taxAmount, grandTotal: built.grandTotal,
      status: 'received', entryType: 'entry', replaces, notes, createdBy: req.user._id,
    });
    created.dc = await InwardDC.create({
      docNumber, sourceType: 'PurchaseInvoice', sourceReference: created.invoice._id,
      purchaseInvoice: created.invoice._id, invoiceNumber, purchase: created.purchase._id, poNumber, vendor: vendor._id,
      items: built.items.map((l) => ({
        product: l.product, brand: l.brand, ...lineUom(l), expectedQuantity: l.quantity, receivedQuantity: l.quantity,
        unitPrice: l.unitPrice, batchNumber: l.batchNumber, manufacturingDate: l.manufacturingDate, expiryDate: l.expiryDate,
        qualityCheckPassed: true,
      })),
      status: 'completed', stockPosted: true, submittedAt: now, receivedBy: req.user._id, notes: 'Purchase Entry',
    });
    for (const line of created.dc.items) {
      const batch = await bookInwardLine({ doc: created.dc, line, qty: line.receivedQuantity, central, userId: req.user._id, updatePurchase: false });
      booked.push({ line, batch });
    }
    await created.dc.save(); // keeps the batch made for each line
  } catch (err) {
    for (const { line, batch } of booked) {
      await applyStockDelta({ product: line.product, delta: -toBase(line.receivedQuantity, line) });
      if (batch) await Batch.deleteOne({ _id: batch });
    }
    if (created.dc) await InventoryTransaction.deleteMany({ referenceId: created.dc._id });
    if (created.dc) await InwardDC.deleteOne({ _id: created.dc._id });
    if (created.invoice) await PurchaseInvoice.deleteOne({ _id: created.invoice._id });
    if (created.purchase) await Purchase.deleteOne({ _id: created.purchase._id });
    throw err;
  }

  await postLedgerPair({
    debitKey: 'purchases', creditKey: 'payable', amount: built.grandTotal,
    narration: `Purchase ${created.invoice.invoiceNumber}${vendorInvoiceNumber ? ` (bill ${vendorInvoiceNumber})` : ''}`,
    referenceType: 'PurchaseInvoice', referenceId: created.invoice._id, userId: req.user._id,
  });
  await rememberPurchaseRates(built.items, vendor._id, units);
  return created;
}

// Stock an invoice actually brought in: the accepted lines of its submitted Inward DCs (rejected DCs booked nothing).
async function postedInward(invoiceId) {
  const dcs = await InwardDC.find({ purchaseInvoice: invoiceId, status: { $ne: 'cancelled' } });
  const lines = [];
  for (const dc of dcs) {
    if (!dc.stockPosted || dc.status === 'rejected') continue;
    for (const l of dc.items) if ((l.receivedQuantity || 0) > 0 && l.qualityCheckPassed !== false) lines.push(l);
  }
  return { dcs, lines };
}

// Takes a purchase invoice back out: its stock, batches, Inward DCs, the order (a Purchase Entry's own order is
// cancelled; a real PO is "un-billed" so it can be invoiced again) and the purchase ledger pair.
// `force`: the caller already checked the stock net of a replacement, so stock is taken unconditionally.
async function reverseInvoice(req, inv, { replacedBy, reason, force = false } = {}) {
  const claimed = await PurchaseInvoice.findOneAndUpdate(
    { _id: inv._id, status: { $ne: 'cancelled' } },
    { $set: { status: 'cancelled', cancelledAt: new Date(), cancelledBy: req.user._id, ...(replacedBy ? { replacedBy } : {}) } },
    { new: true },
  );
  if (!claimed) throw new ApiError(409, 'This purchase was just changed by someone else. Refresh and try again.');

  const { dcs, lines } = await postedInward(inv._id);
  const taken = [];
  for (const line of lines) {
    const qty = toBase(line.receivedQuantity, line);
    if (force) { await applyStockDelta({ product: line.product, delta: -qty }); continue; }
    if (!(await takeStock(line.product, qty))) {
      for (const t of taken) await applyStockDelta({ product: t.product, delta: t.qty });
      await PurchaseInvoice.updateOne({ _id: inv._id }, { $set: { status: inv.status }, $unset: { cancelledAt: 1, cancelledBy: 1, replacedBy: 1 } });
      throw new ApiError(409, 'Stock changed while cancelling (an item was just sold). Nothing was changed - check the stock and try again.');
    }
    taken.push({ product: line.product, qty });
  }
  const central = await mainStoreId();
  for (const line of lines) {
    const qty = toBase(line.receivedQuantity, line);
    if (line.batch) {
      const b = await Batch.findById(line.batch).select('availableQuantity').lean();
      if (b) {
        const left = Math.max(0, round((b.availableQuantity || 0) - qty, 6));
        await Batch.updateOne({ _id: line.batch }, { $set: { availableQuantity: left, ...(left <= 0 ? { status: 'exhausted' } : {}) } });
      }
    }
    await recordInventoryTransaction({
      product: line.product, batch: line.batch, quantity: -qty, type: 'purchase_cancel',
      source: central, sourceModel: 'Store',
      referenceType: 'PurchaseInvoice', referenceId: inv._id, referenceNumber: inv.invoiceNumber,
      notes: replacedBy || force ? 'Purchase edited - old entry reversed' : `Purchase cancelled${reason ? ` - ${reason}` : ''}`, user: req.user._id,
    });
  }
  if (dcs.length) await InwardDC.updateMany({ _id: { $in: dcs.map((d) => d._id) } }, { $set: { status: 'cancelled' } });

  if (inv.entryType === 'entry') {
    await Purchase.updateOne({ _id: inv.purchase }, { $set: { status: 'cancelled' } });
  } else {
    const po = await Purchase.findById(inv.purchase);
    if (po) {
      for (const il of inv.items) {
        const pl = po.items.find((l) => lineKey(l) === lineKey(il));
        if (!pl) continue;
        pl.invoicedQuantity = Math.max(0, round((pl.invoicedQuantity || 0) - il.quantity, 3));
        pl.receivedQuantity = Math.max(0, round((pl.receivedQuantity || 0) - (il.receivedQuantity || 0), 3));
      }
      po.invoicedAmount = Math.max(0, round2((po.invoicedAmount || 0) - (inv.grandTotal || 0)));
      if (po.status !== 'cancelled') {
        const any = po.items.some((l) => (l.invoicedQuantity || 0) > 0);
        const all = po.items.every((l) => (l.invoicedQuantity || 0) >= l.quantity);
        po.status = all ? 'invoiced' : any ? 'partially_invoiced' : 'approved';
      }
      await po.save();
    }
  }
  await postLedgerPair({
    debitKey: 'payable', creditKey: 'purchases', amount: inv.grandTotal,
    narration: `${replacedBy || force ? 'Edited' : 'Cancelled'} purchase ${inv.invoiceNumber}`,
    referenceType: 'PurchaseInvoice', referenceId: inv._id, userId: req.user._id,
  });
}

// An invoice that may still be edited / cancelled: not cancelled, nothing returned against it.
async function loadInvoice(id, { entryOnly = false } = {}) {
  requireId(id, 'Purchase');
  const inv = await PurchaseInvoice.findById(id);
  if (!inv) throw new ApiError(404, 'Purchase not found.');
  if (inv.status === 'cancelled') throw new ApiError(400, 'This purchase is already cancelled.');
  if (entryOnly && inv.entryType !== 'entry') {
    throw new ApiError(400, 'This purchase was made through Purchase Order > Invoice (Advanced). Edit it on the Purchase Invoices screen.');
  }
  if ((inv.returnedAmount || 0) > 0 || inv.items.some((l) => (l.returnedQuantity || 0) > 0)
    || await PurchaseReturn.exists({ purchaseInvoice: inv._id, status: { $ne: 'cancelled' } })) {
    throw new ApiError(400, 'Goods on this purchase were returned to the supplier, so it can no longer be edited or cancelled. Cancel the return first.');
  }
  const { lines } = await postedInward(inv._id);
  return { inv, lines };
}

// Payments made on an invoice move to the invoice that replaces it (vouchers and ledger lines re-pointed).
async function carryPayments(old, fresh) {
  const paid = round2(old.amountPaid || 0);
  if (paid <= 0) return;
  await PurchaseInvoice.updateOne({ _id: fresh._id }, { $set: { amountPaid: paid, payments: old.payments.map((p) => (p.toObject ? p.toObject() : p)) } });
  await PurchaseInvoice.updateOne({ _id: old._id }, { $set: { amountPaid: 0, payments: [] } });
  // A Purchase Entry edit makes a new order: the paid amount moves with it (a PO invoice edit keeps the same order).
  if (String(fresh.purchase) !== String(old.purchase)) {
    await Purchase.updateOne({ _id: fresh.purchase }, { $inc: { amountPaid: paid } });
    await Purchase.updateOne({ _id: old.purchase }, { $inc: { amountPaid: -paid } });
  }
  const paymentIds = old.payments.map((p) => p.payment).filter(Boolean);
  if (paymentIds.length) await Payment.updateMany({ _id: { $in: paymentIds } }, { $set: { referenceId: fresh._id, referenceNumber: fresh.invoiceNumber } });
  await LedgerEntry.updateMany({ referenceId: old._id, referenceType: 'PurchaseInvoice', narration: /^Payment / }, { $set: { referenceId: fresh._id } });
}

// Books every line still to come in on an invoice as received now: one completed Inward DC, batches and stock.
export async function receiveInvoiceNow(req, invoiceId) {
  const inv = await PurchaseInvoice.findById(invoiceId);
  const due = inv.items.map((l) => ({ l, left: round((l.quantity || 0) - (l.receivedQuantity || 0), 3) })).filter((x) => x.left > 0);
  if (!due.length) return inv;
  const central = await mainStoreId();
  const dc = await InwardDC.create({
    docNumber: await generateDocNumber('inwardDC'), sourceType: 'PurchaseInvoice', sourceReference: inv._id,
    purchaseInvoice: inv._id, invoiceNumber: inv.invoiceNumber, purchase: inv.purchase, poNumber: inv.poNumber, vendor: inv.vendor,
    items: due.map(({ l, left }) => ({
      product: l.product, brand: l.brand, ...lineUom(l), expectedQuantity: left, receivedQuantity: left, unitPrice: l.unitPrice,
      batchNumber: l.batchNumber, manufacturingDate: l.manufacturingDate, expiryDate: l.expiryDate, qualityCheckPassed: true,
    })),
    status: 'completed', stockPosted: true, submittedAt: new Date(), receivedBy: req.user._id, notes: 'Received with the purchase invoice',
  });
  for (const line of dc.items) await bookInwardLine({ doc: dc, line, qty: line.receivedQuantity, central, userId: req.user._id, updatePurchase: true });
  await dc.save();
  await PurchaseInvoice.updateOne({ _id: inv._id }, {
    $set: { status: 'received', items: inv.items.map((l) => ({ ...l.toObject(), receivedQuantity: l.quantity })) }, $inc: { __v: 1 },
  });
  await rememberPurchaseRates(inv.items, inv.vendor, unitMap(await loadCustomUnits()));
  return PurchaseInvoice.findById(inv._id);
}

const entryResponse = async (invoiceId) => {
  const inv = await PurchaseInvoice.findById(invoiceId).populate('vendor', 'name verificationStatus').populate('items.product', 'name sku').populate('items.brand', 'name');
  return { ...inv.toJSON(), due: invoiceDue(inv) };
};

// POST /purchases/entry
export const createPurchaseEntry = catchAsync(async (req, res) => {
  const prep = await prepareEntry(req.body);
  if (prep.payNow && prep.payNow.amount > prep.built.grandTotal + 0.001) {
    throw new ApiError(400, `Amount paid (₹${prep.payNow.amount}) cannot be more than the purchase total (₹${prep.built.grandTotal}).`);
  }
  const created = await postEntry(req, prep);
  if (prep.payNow) await payInvoice(req, created.invoice._id, { ...prep.payNow, atEntry: true });
  await recordAudit({
    req, action: 'purchase_entry.create', entity: 'PurchaseInvoice', entityId: created.invoice._id,
    newValue: { invoiceNumber: created.invoice.invoiceNumber, poNumber: created.purchase.poNumber, inwardDC: created.dc.docNumber, grandTotal: prep.built.grandTotal, paid: prep.payNow?.amount || 0 },
  });
  res.status(201).json({ success: true, data: await entryResponse(created.invoice._id) });
});

// PUT /purchases/entry/:id (administrators) - re-posts the purchase with the new lines; payments carry over.
export const updatePurchaseEntry = catchAsync(async (req, res) => {
  const { inv: old, lines: oldLines } = await loadInvoice(req.params.id, { entryOnly: true });
  const prep = await prepareEntry(req.body, { replacing: old._id });
  const paid = round2(old.amountPaid || 0);
  if (prep.built.grandTotal + 0.001 < paid) {
    throw new ApiError(400, `₹${paid} has already been paid on this purchase, so the new total (₹${prep.built.grandTotal}) cannot be less than that.`);
  }
  if (prep.payNow && paid + prep.payNow.amount > prep.built.grandTotal + 0.001) {
    throw new ApiError(400, `Amount paid now (₹${prep.payNow.amount}) is more than the balance (₹${round2(prep.built.grandTotal - paid)}).`);
  }
  await assertStockLeft(stockByProduct(oldLines, 'receivedQuantity'), stockByProduct(prep.built.items));

  // New entry first (stock comes in), then the old one is reversed - stock never dips below zero in between.
  const created = await postEntry(req, prep, { replaces: old._id });
  const fresh = created.invoice;
  await carryPayments(old, fresh);
  await reverseInvoice(req, old, { replacedBy: fresh._id });
  if (prep.payNow) await payInvoice(req, fresh._id, { ...prep.payNow, atEntry: true });
  await recordAudit({
    req, action: 'purchase_entry.update', entity: 'PurchaseInvoice', entityId: fresh._id,
    oldValue: { invoiceNumber: old.invoiceNumber, grandTotal: old.grandTotal },
    newValue: { invoiceNumber: fresh.invoiceNumber, grandTotal: prep.built.grandTotal, replaces: old.invoiceNumber },
  });
  res.json({ success: true, data: await entryResponse(fresh._id), message: `Purchase updated (saved as ${fresh.invoiceNumber}; ${old.invoiceNumber} was reversed).` });
});

// POST /purchases/entry/:id/cancel and /purchases/invoices/:id/cancel (administrators): any purchase invoice
// (Purchase Entry or PO invoice). Its stock and supplier balance are reversed.
export const cancelPurchaseEntry = catchAsync(async (req, res) => {
  const { inv, lines } = await loadInvoice(req.params.id);
  if ((inv.amountPaid || 0) > 0) {
    throw new ApiError(400, `₹${round2(inv.amountPaid)} has been paid on this purchase, so it cannot be cancelled. Edit it instead, or return the goods with a Purchase Return.`);
  }
  await assertStockLeft(stockByProduct(lines, 'receivedQuantity'));
  const reason = req.body?.reason ? String(req.body.reason).slice(0, 200) : undefined;
  await reverseInvoice(req, inv, { reason });
  await recordAudit({ req, action: 'purchase_entry.cancel', entity: 'PurchaseInvoice', entityId: inv._id, oldValue: { status: inv.status, grandTotal: inv.grandTotal }, newValue: { status: 'cancelled', reason } });
  res.json({ success: true, data: await entryResponse(inv._id), message: `Purchase ${inv.invoiceNumber} cancelled; its stock and supplier balance were reversed.` });
});

// ---------- Purchase Invoice (Advanced: against a Purchase Order) ----------

// POST /purchases/invoices - confirming the invoice adds the received goods to stock at once (receiveNow, the
// default). receiveNow: false = goods arrive later on an Inward DC, as before.
export const createInvoice = catchAsync(async (req, res) => {
  let invoice = await createPurchaseInvoiceDoc(req, req.body || {});
  if (req.body?.receiveNow !== false) invoice = await receiveInvoiceNow(req, invoice._id);
  res.status(201).json({ success: true, data: invoice, due: invoiceDue(invoice) });
});

// PUT /purchases/invoices/:id (administrators) - corrects a PO invoice: quantities (re-checked against the order),
// supplier bill no., date, notes. The old invoice is reversed and a corrected one saved; payments carry over.
export const updateInvoice = catchAsync(async (req, res) => {
  const { inv: old, lines: oldLines } = await loadInvoice(req.params.id);
  if (old.entryType === 'entry') throw new ApiError(400, 'This purchase was saved on Purchase Entry - edit it there.');
  const po = await Purchase.findById(old.purchase);
  if (!po || po.status === 'cancelled') throw new ApiError(400, 'The purchase order of this invoice is missing or cancelled.');
  const body = req.body || {};
  const allowOverInvoice = body.allowOverInvoice === true || old.allowOverInvoice === true;
  if (!Array.isArray(body.items) || !body.items.length) throw new ApiError(400, 'Enter the quantity for at least one item.');

  // Validate the new lines against the order as it will be once the old invoice is taken off it.
  const seen = new Set();
  const lines = [];
  for (const it of body.items) {
    const pl = findLine(po.items, it);
    if (!pl) throw new ApiError(400, 'An item is not on this purchase order.');
    if (seen.has(lineKey(pl))) throw new ApiError(400, 'An item appears twice on the invoice.');
    seen.add(lineKey(pl));
    const quantity = round(number(it.quantity, 'Invoice quantity', { min: 0, exclusiveMin: true, integer: !pl.decimal, max: 1000000 }), 3);
    const before = old.items.find((l) => lineKey(l) === lineKey(pl))?.quantity || 0;
    const left = round(pl.quantity - (pl.invoicedQuantity || 0) + before, 3);
    if (quantity > left && !allowOverInvoice) throw new ApiError(400, `Only ${left} of this item can be invoiced (ordered ${pl.quantity}).`);
    lines.push({ product: pl.product, brand: pl.brand || null, quantity, baseFactor: pl.baseFactor || 1, unitPrice: pl.unitPrice, gstRate: pl.gstRate || 0 });
  }
  const newTotal = round2(lines.reduce((t, l) => t + computeItemTotals(l).totalAmount, 0));
  const paid = round2(old.amountPaid || 0);
  if (newTotal + 0.01 < paid) throw new ApiError(400, `₹${paid} has already been paid on this invoice, so the new total (₹${newTotal}) cannot be less than that.`);
  const vendorInvoiceNumber = body.vendorInvoiceNumber !== undefined ? String(body.vendorInvoiceNumber || '').trim().slice(0, 60) || undefined : old.vendorInvoiceNumber;
  if (vendorInvoiceNumber && await PurchaseInvoice.exists({ _id: { $ne: old._id }, vendor: old.vendor, vendorInvoiceNumber, status: { $ne: 'cancelled' } })) {
    throw new ApiError(400, `Vendor invoice ${vendorInvoiceNumber} has already been entered for this vendor.`);
  }
  const notes = body.notes !== undefined ? body.notes : old.notes;
  await requireFields('purchaseInvoice', { vendorInvoiceNumber, notes });
  const receiveNow = body.receiveNow !== false;
  await assertStockLeft(stockByProduct(oldLines, 'receivedQuantity'), receiveNow ? stockByProduct(lines) : new Map());

  await reverseInvoice(req, old, { force: true });
  let fresh = await createPurchaseInvoiceDoc(req, {
    purchaseId: po._id, items: lines.map(({ product, brand, quantity }) => ({ product, brand, quantity })),
    vendorInvoiceNumber, invoiceDate: body.invoiceDate || old.invoiceDate, notes, allowOverInvoice,
  }, { replaces: old._id });
  if (receiveNow) fresh = await receiveInvoiceNow(req, fresh._id);
  await carryPayments(old, fresh);
  await PurchaseInvoice.updateOne({ _id: old._id }, { $set: { replacedBy: fresh._id } });
  await recordAudit({ req, action: 'purchase_invoice.update', entity: 'PurchaseInvoice', entityId: fresh._id, oldValue: { invoiceNumber: old.invoiceNumber, grandTotal: old.grandTotal }, newValue: { invoiceNumber: fresh.invoiceNumber, grandTotal: fresh.grandTotal, replaces: old.invoiceNumber } });
  res.json({ success: true, data: await entryResponse(fresh._id), message: `Invoice updated (saved as ${fresh.invoiceNumber}; ${old.invoiceNumber} was reversed).` });
});

// ---------- Purchase Return ----------

// Sends a saved return's goods out of stock now (Outward DC created and submitted).
async function dispatchReturnNow(req, ret) {
  try {
    const dc = await createOutwardDCDoc(req, { purchaseReturn: ret._id });
    await submitOutwardDCDoc(req, dc._id);
    return { dispatched: true };
  } catch (err) {
    return { dispatched: false, warning: `Return ${ret.returnNumber} saved (supplier balance reduced), but the goods could not leave stock: ${err.message} Send them from Advanced > Outward DC.` };
  }
}

// Stock needed to send a return out, checked before anything is saved.
async function assertReturnStock(invoiceId, items) {
  if (!mongoose.isValidObjectId(invoiceId) || !Array.isArray(items)) return;
  const inv = await PurchaseInvoice.findById(invoiceId).select('items').lean();
  if (!inv) return;
  const need = new Map();
  for (const it of items) {
    const line = findLine(inv.items, it);
    const q = Number(it?.quantity);
    if (!line || !(q > 0) || q > (line.receivedQuantity || 0) - (line.returnedQuantity || 0)) continue; // the return itself explains bad quantities
    const id = String(line.product);
    need.set(id, round((need.get(id) || 0) + toBase(q, line), 6));
  }
  await assertStockLeft(need);
}

// POST /purchases/returns - confirming a return takes the goods out of stock at once (dispatchNow, the default)
// and reduces the supplier balance. dispatchNow: false = send them later on an Outward DC, as before.
export const createReturn = catchAsync(async (req, res) => {
  const dispatchNow = req.body?.dispatchNow !== false;
  if (dispatchNow) await assertReturnStock(req.body?.purchaseInvoiceId, req.body?.items);
  const ret = await createPurchaseReturnDoc(req, req.body || {});
  const out = dispatchNow ? await dispatchReturnNow(req, ret) : { dispatched: false };
  res.status(201).json({ success: true, data: await PurchaseReturn.findById(ret._id), ...out });
});

// POST /purchases/entry/:id/return - the same, from the Purchase Entry list.
export const returnPurchaseEntry = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Purchase');
  await assertReturnStock(req.params.id, req.body?.items);
  const ret = await createPurchaseReturnDoc(req, { purchaseInvoiceId: req.params.id, items: req.body?.items });
  res.status(201).json({ success: true, data: await PurchaseReturn.findById(ret._id), ...(await dispatchReturnNow(req, ret)) });
});

// POST /purchases/returns/:id/cancel (administrators) - the goods sent out come back into stock, the invoice's
// returned quantities and the supplier balance are restored, the ledger pair is reversed.
export const cancelReturn = catchAsync(async (req, res) => {
  requireId(req.params.id, 'Purchase return');
  const ret = await PurchaseReturn.findById(req.params.id);
  if (!ret) throw new ApiError(404, 'Purchase return not found.');
  const claimed = await PurchaseReturn.findOneAndUpdate(
    { _id: ret._id, status: { $ne: 'cancelled' } },
    { $set: { status: 'cancelled', cancelledAt: new Date(), cancelledBy: req.user._id } },
  );
  if (!claimed) throw new ApiError(400, 'This purchase return is already cancelled.');

  const central = await mainStoreId();
  const dcs = await OutwardDC.find({ purchaseReturn: ret._id, status: { $ne: 'cancelled' } });
  for (const dc of dcs) {
    if (dc.stockPosted && ['dispatched', 'received'].includes(dc.status)) {
      for (const line of dc.items) {
        const qty = toBase(line.dispatchedQuantity || 0, line);
        if (!(qty > 0)) continue;
        await applyStockDelta({ product: line.product, delta: qty });
        if (line.batch) await Batch.updateOne({ _id: line.batch }, { $inc: { availableQuantity: qty }, $set: { status: 'active' } });
        await recordInventoryTransaction({
          product: line.product, batch: line.batch, quantity: qty, type: 'purchase_return_cancel',
          destination: central, destinationModel: 'Store',
          referenceType: 'PurchaseReturn', referenceId: ret._id, referenceNumber: ret.returnNumber,
          notes: `Return ${ret.returnNumber} cancelled - goods back in stock`, user: req.user._id,
        });
      }
    }
  }
  if (dcs.length) await OutwardDC.updateMany({ _id: { $in: dcs.map((d) => d._id) } }, { $set: { status: 'cancelled' } });

  const inv = await PurchaseInvoice.findById(ret.purchaseInvoice);
  if (inv) {
    const items = inv.items.map((l) => {
      const r = ret.items.find((x) => lineKey(x) === lineKey(l));
      const o = l.toObject();
      return r ? { ...o, returnedQuantity: Math.max(0, round((o.returnedQuantity || 0) - r.quantity, 3)) } : o;
    });
    await PurchaseInvoice.updateOne({ _id: inv._id }, { $set: { items, returnedAmount: Math.max(0, round2((inv.returnedAmount || 0) - ret.totalAmount)) }, $inc: { __v: 1 } });
  }
  if (ret.purchase) await Purchase.updateOne({ _id: ret.purchase }, { $inc: { returnedAmount: -ret.totalAmount } });
  await postLedgerPair({
    debitKey: 'purchases', creditKey: 'payable', amount: ret.totalAmount,
    narration: `Return ${ret.returnNumber} cancelled`, referenceType: 'PurchaseReturn', referenceId: ret._id, userId: req.user._id,
  });
  await recordAudit({ req, action: 'purchase_return.cancel', entity: 'PurchaseReturn', entityId: ret._id, oldValue: { status: ret.status }, newValue: { status: 'cancelled', reason: req.body?.reason } });
  res.json({ success: true, data: await PurchaseReturn.findById(ret._id), message: `Return ${ret.returnNumber} cancelled; stock and supplier balance restored.` });
});

export default {
  createPurchaseEntry, updatePurchaseEntry, cancelPurchaseEntry, returnPurchaseEntry,
  createInvoice, updateInvoice, createReturn, cancelReturn,
};

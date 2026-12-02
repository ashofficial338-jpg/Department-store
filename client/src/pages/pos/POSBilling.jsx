import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Plus, Trash2, Printer, RotateCcw, X } from 'lucide-react';
import { Button, Modal } from '../../components/ui/index.js';
import { productService, salesService, settingsService, tradeService } from '../../services/index.js';
import CustomerField from '../../components/CustomerField.jsx';
import { useFieldRules } from '../../hooks/useFieldRules.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { isAdmin } from '../../utils/permissions.js';
import { formatCurrency } from '../../utils/format.js';
import {
  toUnitMap, productUnits, billingUnits, quickSizes, wholeError, fmtQty, unitShort, isMeasure, round, round2, parseOption, convert, unitRate, normCode, compatible,
} from '../../utils/units.js';
import ReceiptView from './ReceiptView.jsx';
import { PrintButton } from '../../components/DocumentPreview.jsx';
import { ExcelImportExport } from '../../components/ExcelImportExport.jsx';

// Billing = the Sales Entry. A saved bill IS the sale: Sales History, reports, customer balance, stock, accounts
// and the dashboard all read it - nothing is entered twice.
// Every line: product, quantity in any unit that converts to the product's stock unit, and a rate. The rate starts
// at the Product Master selling price (per its selling unit, or a unit's own rate such as per box) and can be
// changed; a product without a selling price needs a typed rate. The product's discount % applies only at the
// catalogue rate. Every line takes stock; a bill that needs more than the stock is refused. An optional bill
// discount (before GST) is spread over the lines by value. GST from Products > Pricing & GST. The server
// recalculates everything when the bill is saved.

const newRequestId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
let seq = 0;
const blankLine = () => ({ key: ++seq, product: '', quantity: '', unit: '', unitText: '', manual: false, unitFactor: '', rate: '', rateUnit: '', touched: false, info: null, step: null, brand: '', brands: [] });
// Everyday unit names offered in the Unit box (any other name can be typed too).
const COMMON_UNITS = ['Pieces', 'Kg', 'Grams', 'Litres', 'ml', 'Box', 'Pack', 'Packet', 'Dozen', 'Bag', 'Bottle', 'Bundle', 'Meter'];

// What a typed unit means for this product: a unit it can convert (normal line) or a manual unit (rate per that
// unit, stock = quantity x "1 unit = N stock units"). Blank = the product's selling unit (the unit is optional).
function resolveTyped(text, p, units) {
  const t = String(text || '').trim();
  const { sellingUnit, baseUnit } = productUnits(p, units);
  if (!t) return { unit: sellingUnit, manual: false };
  const code = normCode(t);
  if (units.has(code) && compatible(code, baseUnit, units, p)) return { unit: code, manual: false };
  // A standard measure that does not fit (rice in litres) stays an error; pack words and new words are manual units.
  if (units.has(code) && !units.get(code).family.startsWith('pack:')) return { unit: code, manual: false };
  return { unit: '', manual: true };
}
const PAYMENT_MODES = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank_transfer', 'Bank']];
// Built-in units, used until GET /products/units answers (and if it fails).
const FALLBACK_UNITS = toUnitMap([
  { code: 'mg', short: 'mg', family: 'mass', factor: 0.001 }, { code: 'g', short: 'g', family: 'mass', factor: 1 },
  { code: 'kg', short: 'kg', family: 'mass', factor: 1000 }, { code: 'ml', short: 'ml', family: 'volume', factor: 1 },
  { code: 'l', short: 'L', family: 'volume', factor: 1000 }, { code: 'pcs', short: 'pc', family: 'each', factor: 1 },
  { code: 'dozen', short: 'dozen', family: 'each', factor: 12 },
]);

// GST on one line, rounded the same way as the server: tax to paise, CGST = half, SGST = the rest.
export function lineGst(taxable, gstRate, interState) {
  const tax = round2((taxable * (Number(gstRate) || 0)) / 100);
  const cgst = interState ? 0 : round2(tax / 2);
  return { tax, cgst, sgst: interState ? 0 : round2(tax - cgst), igst: interState ? tax : 0 };
}

// Product Master rate for a unit: the unit's own selling rate, else the selling price per the selling unit.
function catalogueRate(p, unit, units) {
  const own = unitRate(p, unit, 'sellingPrice');
  if (own !== null) return { rate: own, rateUnit: unit };
  return { rate: Number(p.sellingPrice) > 0 ? Number(p.sellingPrice) : null, rateUnit: productUnits(p, units).sellingUnit };
}

// Amounts of one line before the bill discount, exactly like the server.
function calcLine(l, units) {
  if (!l.info) return null;
  const p = l.info;
  const { baseUnit } = productUnits(p, units);
  if (l.manual) {
    const label = String(l.unitText).trim();
    const factor = l.unitFactor === '' ? 1 : Number(l.unitFactor);
    const { sellingUnit } = productUnits(p, units);
    const sellQty = convert(factor > 0 ? factor : 1, baseUnit, sellingUnit, units, p);
    const catRate = Number(p.sellingPrice) > 0 && !Number.isNaN(sellQty) ? round(sellQty * Number(p.sellingPrice), 4) : null;
    const cat = { rate: catRate, rateUnit: label };
    const rate = l.touched ? (l.rate === '' ? null : Number(l.rate)) : catRate;
    const out = { baseUnit, rateUnit: label, rate, cat, edited: false, gross: 0, discount: 0, taxable: 0, baseQty: 0, manual: true };
    const q = Number(l.quantity);
    if (!(factor > 0)) return { ...out, error: `enter how much stock 1 ${label} is` };
    if (!(q > 0)) return out;
    out.baseQty = round(q * factor, 6);
    if (rate === null || !(rate >= 0)) return out;
    out.edited = catRate === null || Math.abs(rate - catRate) > 0.00001;
    out.gross = round2(q * rate);
    out.discount = out.edited ? 0 : round2((out.gross * Math.min(100, Math.max(0, Number(p.discountPercent) || 0))) / 100);
    out.taxable = round2(out.gross - out.discount);
    return out;
  }
  const cat = catalogueRate(p, l.unit, units);
  const rateUnit = l.touched && l.rateUnit ? l.rateUnit : cat.rateUnit;
  const rate = l.touched ? (l.rate === '' ? null : Number(l.rate)) : cat.rate;
  const out = { baseUnit, rateUnit, rate, cat, edited: false, gross: 0, discount: 0, taxable: 0, baseQty: 0 };
  const q = Number(l.quantity);
  if (!(q > 0) || !l.unit) return out;
  const bq = convert(q, l.unit, baseUnit, units, p);
  if (Number.isNaN(bq)) return { ...out, error: `${unitShort(l.unit, units)} does not convert to ${unitShort(baseUnit, units)}` };
  out.baseQty = bq;
  if (rate === null || !(rate >= 0)) return out;
  const rq = convert(q, l.unit, rateUnit, units, p);
  if (Number.isNaN(rq)) return { ...out, error: 'unit' };
  out.edited = cat.rate === null || rateUnit !== cat.rateUnit || Math.abs(rate - cat.rate) > 0.00001;
  out.gross = round2(rq * rate);
  out.discount = out.edited ? 0 : round2((out.gross * Math.min(100, Math.max(0, Number(p.discountPercent) || 0))) / 100);
  out.taxable = round2(out.gross - out.discount);
  return out;
}

// Bill discount spread over the lines by taxable value; the last line takes the rounding remainder (as the server).
function spread(taxables, discount) {
  const total = round2(taxables.reduce((t, v) => t + v, 0));
  if (!(discount > 0) || !(total > 0)) return taxables.map(() => 0);
  let left = discount;
  return taxables.map((t, i) => {
    const share = i === taxables.length - 1 ? round2(left) : round2((discount * t) / total);
    const take = Math.min(share, t);
    left = round2(left - take);
    return take;
  });
}

function printReceipt() {
  const node = document.getElementById('receipt');
  if (!node) return;
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentWindow.document;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>Bill</title><style>
    body{font-family:'Courier New',monospace;font-size:12px;margin:8px;width:280px;color:#000}
    .row{display:flex;justify-content:space-between;gap:8px}.center{text-align:center}.b{font-weight:700}
    .sep{border-top:1px dashed #000;margin:6px 0}.muted{color:#444}
  </style></head><body>${node.innerHTML}</body></html>`);
  doc.close();
  setTimeout(() => { frame.contentWindow.focus(); frame.contentWindow.print(); setTimeout(() => frame.remove(), 1000); }, 150);
}

export function POSBilling() {
  const { user } = useAuth();
  const admin = isAdmin(user);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [products, setProducts] = useState([]);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [units, setUnits] = useState(FALLBACK_UNITS);
  const [lines, setLines] = useState([blankLine()]);
  const [payment, setPayment] = useState('cash');
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [gstType, setGstType] = useState('intra');
  // Customer (optional; needed for credit) and the amount received now ('' = the whole bill).
  const [customer, setCustomer] = useState(null); // { _id, name, phone } existing, or { isNew: true, name, phone }
  const [received, setReceived] = useState('');
  const [billDiscount, setBillDiscount] = useState('');
  const [editing, setEditing] = useState(null); // saved bill being edited (administrators)
  const { req } = useFieldRules();
  const requestId = useRef(newRequestId());
  useEffect(() => {
    productService.names()
      .then((r) => setProducts(r.data))
      .catch((err) => toast.error(err.message))
      .finally(() => setLoadingProducts(false));
    productService.units().then((r) => setUnits(toUnitMap(r.data))).catch(() => {});
    settingsService.get().then((r) => setGstType(r.data.gstType || 'intra')).catch(() => {});
  }, []);

  // "Save & Print": print as soon as the saved bill is on screen.
  useEffect(() => { if (receipt) setTimeout(printReceipt, 200); }, [receipt]);

  const interState = gstType === 'inter';
  const filledLines = (list) => list.filter((l) => l.product || l.quantity !== '' || l.rate !== '');

  // Line amounts, bill discount, GST grouped by rate (for "CGST @ 2.5%" rows) and the final total.
  const summary = useMemo(() => {
    const calcs = new Map(lines.map((l) => [l.key, calcLine(l, units)]));
    const sent = filledLines(lines).filter((l) => l.product);
    const taxables = sent.map((l) => calcs.get(l.key)?.taxable || 0);
    const value = round2(taxables.reduce((t, v) => t + v, 0));
    const disc = Math.min(Math.max(0, Number(billDiscount) || 0), value);
    const shares = spread(taxables, round2(disc));
    const groups = new Map();
    let taxable = 0; let discount = 0;
    sent.forEach((l, i) => {
      const c = calcs.get(l.key);
      const t = round2((c?.taxable || 0) - shares[i]);
      const rate = Number(l.info?.gstRate) || 0;
      const g = lineGst(t, rate, interState);
      taxable += t;
      discount += (c?.discount || 0) + shares[i];
      const grp = groups.get(rate) || { rate, cgst: 0, sgst: 0, igst: 0 };
      grp.cgst += g.cgst; grp.sgst += g.sgst; grp.igst += g.igst;
      groups.set(rate, grp);
    });
    const rows = [...groups.values()].filter((g) => g.rate > 0).sort((a, b) => a.rate - b.rate)
      .map((g) => ({ rate: g.rate, cgst: round2(g.cgst), sgst: round2(g.sgst), igst: round2(g.igst) }));
    const tax = round2(rows.reduce((t, g) => t + g.cgst + g.sgst + g.igst, 0));
    taxable = round2(taxable);
    return { calcs, value, taxable, discount: round2(discount), billDiscount: round2(disc), rows, tax, total: round2(taxable + tax) };
  }, [lines, interState, units, billDiscount]);
  const { total, calcs } = summary;
  const paidNow = received === '' ? total : Math.min(total, Math.max(0, Number(received) || 0));
  const due = round2(total - paidNow);

  // Stock a bill line can use: the chosen brand's stock, or the product's total stock (+ what the bill being edited took).
  const backFor = (l) => round((editing?.items || []).filter((x) => String(x.product?._id || x.product) === l.product && (!l.brand || String(x.brand?._id || x.brand || '') === l.brand))
    .reduce((t, x) => t + (x.baseQty || 0), 0), 6);
  const stockFor = (l) => {
    const s = l.brand ? (l.brands.find((b) => b.brandId === l.brand)?.stock ?? 0) : l.info?.stock;
    return s === null || s === undefined ? s : round(s + backFor(l), 6);
  };
  const stockNeeded = (list, productId, brand = '') => round(list.filter((l) => l.info && l.product === productId && (!brand || l.brand === brand))
    .reduce((t, l) => t + (calcs.get(l.key)?.baseQty || 0), 0), 6);
  const overStock = (list, l) => l.info && stockFor(l) !== null && stockFor(l) !== undefined && stockNeeded(list, l.product, l.brand) > stockFor(l) + 1e-9;

  function update(key, patch) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  const focusQty = (key) => setTimeout(() => document.getElementById(`qty-${key}`)?.focus(), 0);
  const isBlank = (l) => !l.product && l.quantity === '' && l.rate === '';

  // First quantity / unit: 1 piece / pack; a pre-packed item sold by weight or volume gets its first size
  // (1 L milk); a loose item waits for the weight to be entered.
  function defaultsFor(p) {
    const { sellingUnit } = productUnits(p, units);
    if (!isMeasure(units.get(sellingUnit))) return { quantity: '1', unit: sellingUnit, step: 1 };
    const sizes = quickSizes(p, units);
    if (p.productType === 'packed' && sizes.length) return { quantity: String(sizes[0].quantity), unit: sizes[0].unit, step: sizes[0].quantity };
    const plain = (p.unitOptions || []).map((t) => parseOption(t, units)).find((o) => o && !o.quantity && billingUnits(p, units).includes(o.unit));
    return { quantity: '', unit: plain?.unit || sellingUnit, step: null };
  }

  async function loadStock(key, id) {
    try {
      const full = (await productService.getOne(id)).data;
      setLines((prev) => prev.map((l) => (l.key === key && l.product === id ? { ...l, info: { ...l.info, stock: full.stock ?? 0 } } : l)));
    } catch { /* stock is checked again when the bill is saved */ }
    try {
      const b = await tradeService.saleBrands(id);
      setLines((prev) => prev.map((l) => (l.key === key && l.product === id ? { ...l, brands: b.data } : l)));
    } catch { /* brand choice is optional */ }
  }

  // The product picked in a row's dropdown.
  function pickProduct(key, id) {
    const p = products.find((x) => x._id === id);
    if (!p) { update(key, { product: '', info: null }); return; }
    const d = defaultsFor(p);
    update(key, { product: id, info: { ...p, stock: null }, ...d, unitText: units.get(d.unit)?.short || d.unit, manual: false, unitFactor: '', rate: '', rateUnit: '', touched: false, brand: '', brands: [] });
    focusQty(key);
    loadStock(key, id);
  }

  function addLine() {
    const line = blankLine();
    setLines((prev) => [...prev, line]);
    setTimeout(() => document.getElementById(`product-${line.key}`)?.focus(), 0);
  }

  function removeLine(key) {
    setLines((prev) => (prev.length === 1 ? [blankLine()] : prev.filter((l) => l.key !== key)));
  }

  function clearBill() {
    setLines([blankLine()]);
    setPayment('cash');
    setCustomer(null);
    setReceived('');
    setBillDiscount('');
    setEditing(null);
    if (searchParams.get('edit')) setSearchParams({}, { replace: true });
    requestId.current = newRequestId();
  }

  // Edit a saved bill (Sales History > Edit, administrators): load it into the screen.
  useEffect(() => {
    const id = searchParams.get('edit');
    if (!id || loadingProducts || editing?._id === id) return;
    if (!admin) { toast.error('Only an administrator can edit a saved bill.'); return; }
    salesService.getOne(id).then((r) => {
      const sale = r.data;
      if (sale.billType !== 'simple' || sale.status !== 'completed') { toast.error('Only a completed bill from this screen can be edited.'); return; }
      const loaded = sale.items.map((it) => {
        const pid = String(it.product?._id || it.product);
        const p = products.find((x) => x._id === pid);
        const cat = p ? catalogueRate(p, it.unit, units) : { rate: null };
        return {
          ...blankLine(), product: pid, info: p ? { ...p, stock: null } : null, quantity: String(it.quantity),
          ...(it.manualUnit ? { unit: '', manual: true, unitText: it.unit, unitFactor: String(it.unitFactor ?? 1) } : { unit: it.unit, unitText: units.get(it.unit)?.short || it.unit }),
          rate: String(it.unitPrice), rateUnit: it.rateUnit, touched: !!it.rateEdited || cat.rate === null || !!it.manualUnit,
          brand: it.brand ? String(it.brand._id || it.brand) : '', step: null,
        };
      });
      setLines(loaded);
      loaded.forEach((l) => l.product && loadStock(l.key, l.product));
      setCustomer(sale.customer?._id ? { _id: sale.customer._id, name: sale.customer.name, phone: sale.customer.phone } : null);
      setReceived(sale.amountPaid < sale.grandTotal ? String(sale.amountPaid) : '');
      setBillDiscount(sale.billDiscount ? String(sale.billDiscount) : '');
      setPayment((sale.payments || []).find((p) => p.method !== 'credit')?.method || 'cash');
      setEditing(sale);
      requestId.current = newRequestId();
    }).catch((err) => toast.error(err.message));
  }, [searchParams, loadingProducts]); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveBill() {
    const filled = lines.filter((l) => !isBlank(l));
    if (!filled.length) { toast.error('Add at least one product to the bill.'); return; }
    for (const [i, l] of filled.entries()) {
      const c = calcs.get(l.key);
      if (!l.product || !l.info) { toast.error(`Row ${i + 1}: select a product.`); return; }
      if (!(Number(l.quantity) > 0)) { toast.error(`Row ${i + 1}: enter the quantity.`); return; }
      const whole = wholeError(l, units);
      if (whole) { toast.error(`Row ${i + 1}: quantity ${whole}.`); return; }
      if (c?.error) { toast.error(`Row ${i + 1}: ${c.error}.`); return; }
      if (c?.rate === null || c?.rate === undefined || !(c.rate >= 0)) { toast.error(`Row ${i + 1}: enter the rate for ${l.info.name}.`); return; }
      if (overStock(filled, l)) {
        toast.error(`Row ${i + 1}: only ${fmtQty(stockFor(l), c.baseUnit, units)} of ${l.info.name}${l.brand ? ` (${l.brands.find((b) => b.brandId === l.brand)?.brandName})` : ''} in stock.`); return;
      }
    }
    if (Number(billDiscount) > summary.value + 0.001) { toast.error('The bill discount is more than the bill value.'); return; }
    if (!(total > 0)) { toast.error('The bill total must be more than zero.'); return; }
    if (received !== '' && (Number(received) < 0 || Number(received) > total + 0.001)) { toast.error('Amount received must be between 0 and the bill total.'); return; }
    if (due > 0.001 && !customer) { toast.error('Select or add the customer for a credit / part-paid bill.'); return; }
    if (!customer && req('billing', 'customer')) { toast.error('Select or add the customer (mandatory in Settings).'); return; }
    if (customer?.isNew && customer.phone && !/^[6-9][0-9]{9}$/.test(String(customer.phone).replace(/\D/g, '').slice(-10))) { toast.error('The mobile number must be 10 digits.'); return; }
    setSaving(true);
    try {
      const res = await salesService.createSimple({
        items: filled.map((l) => {
          const c = calcs.get(l.key);
          return {
            product: l.product, quantity: Number(l.quantity),
            ...(l.manual
              ? { unit: String(l.unitText).trim(), manualUnit: true, unitFactor: l.unitFactor === '' ? 1 : Number(l.unitFactor), rate: c.rate }
              : { unit: l.unit, ...(c.edited ? { rate: c.rate, rateUnit: c.rateUnit } : {}) }),
            ...(l.brand ? { brand: l.brand } : {}),
          };
        }),
        paymentMethod: payment,
        ...(Number(billDiscount) > 0 ? { billDiscount: Number(billDiscount) } : {}),
        ...(received !== '' ? { amountReceived: Number(received) } : {}),
        ...(customer && !customer.isNew ? { customer: customer._id } : {}),
        ...(customer?.isNew ? { newCustomer: { name: customer.name, phone: customer.phone } } : {}),
        ...(editing ? { replaces: editing._id } : {}),
        clientRequestId: requestId.current,
      });
      if (res.message) toast.success(res.message);
      setReceipt({ ...res.data, customer: customer ? { name: customer.name, phone: customer.phone } : null });
      clearBill();
    } catch (err) { toast.error(err.message); } finally { setSaving(false); }
  }

  const inputCls = 'w-full h-10 rounded-lg border px-3 text-sm bg-[var(--bg-surface)] focus:outline-none focus:!border-gold-500';
  const inputStyle = { borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' };
  const muted = { color: 'var(--text-muted)' };

  return (
    <div className="max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>Billing</h1>
          <p className="text-sm" style={muted}>Saving a bill records the sale, takes the stock and updates the customer, accounts and reports. The rate comes from Product Master and can be changed.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 ml-auto">
          <span className="px-3 h-8 inline-flex items-center rounded-full text-xs font-semibold" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
            title="Change in Products > Pricing & GST">
            GST: {interState ? 'Inter-State (IGST)' : 'Intra-State (CGST + SGST)'}
          </span>
          <ExcelImportExport kind="sale" />
          <Button variant="outline" icon={RotateCcw} onClick={clearBill}>New Bill</Button>
        </div>
      </div>

      {editing && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}>
          <span>Editing bill <strong>{editing.invoiceNumber}</strong> - saving cancels it and saves the corrected bill (stock and customer balance are adjusted).</span>
          <button type="button" onClick={() => { clearBill(); navigate('/sales/history'); }} className="inline-flex items-center gap-1 text-xs underline"><X size={13} /> Stop editing</button>
        </div>
      )}

      <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[760px]">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide" style={{ background: 'var(--bg-surface-muted)', color: 'var(--text-muted)' }}>
                <th className="px-3 py-2.5 font-semibold">Product Name</th>
                <th className="px-3 py-2.5 font-semibold w-40">Quantity</th>
                <th className="px-3 py-2.5 font-semibold w-36">Unit</th>
                <th className="px-3 py-2.5 font-semibold w-40">Rate</th>
                <th className="px-3 py-2.5 font-semibold w-36 text-right">Amount</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const c = calcs.get(l.key);
                const whole = l.info ? wholeError(l, units) : '';
                const over = overStock(lines, l);
                const shownRate = l.touched ? l.rate : (c?.rate ?? '');
                return (
                  <tr key={l.key} className="align-top" style={{ borderTop: '1px solid var(--border-subtle)' }}>
                    <td className="px-3 py-2">
                      <select id={`product-${l.key}`} value={l.product} onChange={(e) => pickProduct(l.key, e.target.value)} className={inputCls} style={inputStyle} aria-label={`Row ${i + 1} product`}>
                        <option value="">{loadingProducts ? 'Loading…' : products.length ? 'Select product' : 'No products – add in Product Master'}</option>
                        {products.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                      </select>
                      {l.info && l.brands.length > 0 && (
                        <select value={l.brand} onChange={(e) => update(l.key, { brand: e.target.value })} className={`${inputCls} mt-1 !h-8 text-xs`} style={inputStyle} aria-label={`Row ${i + 1} brand`}>
                          <option value="">Any brand (oldest stock first)</option>
                          {l.brands.map((b) => <option key={b.brandId} value={b.brandId} disabled={!(b.stock > 0)}>{b.brandName} - stock {fmtQty(b.stock, c?.baseUnit, units)}</option>)}
                        </select>
                      )}
                      {l.info && (
                        <div className="text-[11px] mt-1 flex flex-wrap gap-x-2" style={muted}>
                          {l.info.productType && <span className="capitalize">{l.info.productType === 'loose' ? 'Loose' : 'Pre-packed'}</span>}
                          <span>GST {l.info.gstRate || 0}%</span>
                          <span className={over || stockFor(l) === 0 ? 'text-rose-600 font-semibold' : ''}>{l.brand ? 'Brand stock' : 'Stock'} {stockFor(l) === null ? '…' : fmtQty(stockFor(l), c?.baseUnit, units)}</span>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <input id={`qty-${l.key}`} type="number" inputMode="decimal" min="0" step="any" placeholder="0" value={l.quantity}
                        onChange={(e) => update(l.key, { quantity: e.target.value })} className={`${inputCls} text-right ${whole || over ? '!border-rose-400' : ''}`} style={inputStyle} aria-label={`Row ${i + 1} quantity`} />
                      {l.info && quickSizes(l.info, units).length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {quickSizes(l.info, units).map((o) => {
                            const on = Number(l.quantity) === o.quantity && l.unit === o.unit;
                            return (
                              <button key={`${o.quantity}${o.unit}`} type="button" onClick={() => update(l.key, { quantity: String(o.quantity), unit: o.unit, unitText: units.get(o.unit)?.short || o.unit, manual: false, step: o.quantity })}
                                className={`px-1.5 h-6 rounded text-[11px] font-medium border transition-colors ${on ? 'bg-gold-600 text-white border-transparent' : 'hover:bg-gold-50'}`}
                                style={on ? {} : { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                                {fmtQty(o.quantity, o.unit, units)}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {(whole || over || c?.error) && <div className="text-[11px] mt-0.5 text-rose-600">{whole || c?.error || 'More than the stock'}</div>}
                    </td>
                    <td className="px-3 py-2">
                      {l.info ? (
                        <>
                          <input list={`units-${l.key}`} value={l.unitText} placeholder={units.get(productUnits(l.info, units).sellingUnit)?.short || 'Unit'} maxLength={20}
                            onChange={(e) => {
                              const r = resolveTyped(e.target.value, l.info, units);
                              const fam = units.get(r.unit)?.family;
                              update(l.key, { unitText: e.target.value, unit: r.unit, manual: r.manual, ...(r.manual ? { touched: l.touched || l.rate !== '' } : {}), step: fam === 'mass' || fam === 'volume' || r.manual ? null : 1 });
                            }}
                            className={inputCls} style={inputStyle} aria-label={`Row ${i + 1} unit`} title="Pick a unit or type your own (optional)" />
                          <datalist id={`units-${l.key}`}>
                            {[...new Set([...billingUnits(l.info, units).map((code) => units.get(code)?.short || code), ...COMMON_UNITS])].map((u) => <option key={u} value={u} />)}
                          </datalist>
                          {l.manual && String(l.unitText).trim() && (
                            <label className="flex items-center gap-1 mt-1 text-[11px] whitespace-nowrap" style={muted} title="How much stock one of this unit takes">
                              1 {String(l.unitText).trim()} =
                              <input type="number" min="0" step="any" value={l.unitFactor} placeholder="1" onChange={(e) => update(l.key, { unitFactor: e.target.value })}
                                className="w-14 rounded border px-1 py-0.5 text-right" style={inputStyle} aria-label={`Row ${i + 1} stock per unit`} />
                              {unitShort(productUnits(l.info, units).baseUnit, units, 2)}
                            </label>
                          )}
                        </>
                      ) : <div className="h-10" />}
                    </td>
                    <td className="px-3 py-2">
                      {l.info && (
                        <>
                          <div className="relative">
                            <input type="number" inputMode="decimal" min="0" step="any" placeholder="Rate" value={shownRate}
                              onChange={(e) => update(l.key, { rate: e.target.value, rateUnit: c?.rateUnit, touched: true })}
                              onKeyDown={(e) => { if (e.key === 'Enter' && i === lines.length - 1) { e.preventDefault(); addLine(); } }}
                              className={`${inputCls} text-right pr-12 ${c?.rate === null ? '!border-amber-400' : ''}`} style={inputStyle} aria-label={`Row ${i + 1} rate`} />
                            <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px]" style={muted}>/ {c?.manual ? c.rateUnit : unitShort(c?.rateUnit, units, 1)}</span>
                          </div>
                          {c?.edited && c.cat.rate !== null && (
                            <button type="button" className="text-[11px] mt-0.5 underline" style={muted} onClick={() => update(l.key, { rate: '', rateUnit: '', touched: false })}>
                              Price {formatCurrency(c.cat.rate)} - reset
                            </button>
                          )}
                          {c?.rate === null && <div className="text-[11px] mt-0.5 text-amber-700">No price in Product Master - enter the rate</div>}
                        </>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      <div className="font-semibold pt-2" style={{ color: 'var(--text-primary)' }}>{formatCurrency(c?.taxable || 0)}</div>
                      {c?.discount > 0 && <div className="text-[11px] text-emerald-700">−{formatCurrency(c.discount)} ({l.info.discountPercent}% off)</div>}
                    </td>
                    <td className="pr-2 py-2 text-center">
                      <button type="button" onClick={() => removeLine(l.key)} title="Remove row" className="mt-1 p-1.5 rounded-lg text-graphite-400 hover:text-rose-600 hover:bg-rose-50"><Trash2 size={15} /></button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="px-3 py-2.5" style={{ borderTop: '1px solid var(--border-subtle)' }}>
          <Button variant="ghost" size="sm" icon={Plus} onClick={addLine}>Add Item</Button>
        </div>
      </div>

      <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
        <div className="flex flex-col gap-3 min-w-0 sm:max-w-md w-full">
          <CustomerField value={customer} onChange={setCustomer} />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm" style={muted}>Payment</span>
            {PAYMENT_MODES.map(([m, label]) => (
              <button key={m} type="button" onClick={() => setPayment(m)}
                className={`px-3.5 h-9 rounded-full text-sm font-medium border transition-colors ${payment === m ? 'bg-gold-600 text-white border-transparent' : 'hover:bg-gold-50'}`}
                style={payment === m ? {} : { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="amount-received" className="text-sm" style={muted}>Amount received</label>
            <input id="amount-received" type="number" inputMode="decimal" min="0" step="any" placeholder={total > 0 ? String(total) : 'Full amount'}
              value={received} onChange={(e) => setReceived(e.target.value)} className={`${inputCls} !w-36 text-right`} style={inputStyle} />
            {received !== '' && <button type="button" className="text-xs underline" style={muted} onClick={() => setReceived('')}>Full amount</button>}
            <button type="button" className="text-xs underline" style={muted} onClick={() => setReceived('0')}>Full credit</button>
          </div>
          {due > 0.001 && (
            <div className="text-sm font-medium text-rose-600">Balance due {formatCurrency(due)} - added to {customer ? (customer.name || 'the customer') : 'the customer (select one)'}&apos;s account</div>
          )}
        </div>
        <div className="flex flex-col sm:flex-row sm:items-end gap-4 sm:gap-5">
          <div className="text-sm tabular-nums sm:min-w-[260px]" style={{ color: 'var(--text-secondary)' }}>
            <div className="flex justify-between items-center gap-6 mb-1">
              <label htmlFor="bill-discount">Bill discount ₹</label>
              <input id="bill-discount" type="number" inputMode="decimal" min="0" step="any" placeholder="0" value={billDiscount}
                onChange={(e) => setBillDiscount(e.target.value)} className={`${inputCls} !w-28 !h-8 text-right`} style={inputStyle} />
            </div>
            {summary.discount > 0 && <div className="flex justify-between gap-6"><span>Discount</span><span className="text-emerald-700">−{formatCurrency(summary.discount)}</span></div>}
            <div className="flex justify-between gap-6"><span>Taxable Amount</span><span>{formatCurrency(summary.taxable)}</span></div>
            {summary.rows.map((g) => (interState ? (
              <div key={g.rate} className="flex justify-between gap-6"><span>IGST @ {g.rate}%</span><span>{formatCurrency(g.igst)}</span></div>
            ) : (
              <div key={g.rate}>
                <div className="flex justify-between gap-6"><span>CGST @ {g.rate / 2}%</span><span>{formatCurrency(g.cgst)}</span></div>
                <div className="flex justify-between gap-6"><span>SGST @ {g.rate / 2}%</span><span>{formatCurrency(g.sgst)}</span></div>
              </div>
            )))}
            <div className="flex justify-between gap-6"><span>Total GST</span><span>{formatCurrency(summary.tax)}</span></div>
            <div className="flex justify-between gap-6 mt-1 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <span className="text-xs uppercase tracking-wide self-center" style={muted}>Total Amount</span>
              <span className="text-2xl font-bold" style={{ color: 'var(--text-primary)' }}>{formatCurrency(total)}</span>
            </div>
          </div>
          <Button icon={Printer} onClick={saveBill} loading={saving} disabled={!(total > 0)}>{editing ? 'Save Changes & Print' : 'Save & Print'}</Button>
        </div>
      </div>

      <Modal open={!!receipt} onClose={() => setReceipt(null)} title="Bill Saved" size="sm"
        footer={<div className="flex w-full gap-2">{receipt?._id && <PrintButton kind="sales-invoice" id={receipt._id} title={`Invoice ${receipt.invoiceNumber}`} label="A4 Invoice" size="md" />}<Button icon={Printer} onClick={printReceipt} className="flex-1">Print Bill</Button></div>}
      >
        {receipt && <ReceiptView sale={receipt} />}
      </Modal>
    </div>
  );
}

export default POSBilling;

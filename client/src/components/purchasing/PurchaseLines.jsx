import { useState } from 'react';
import toast from 'react-hot-toast';
import { X, Plus, Copy } from 'lucide-react';
import { Button, Select, Input } from '../ui/index.js';
import ProductPicker from '../ProductPicker.jsx';
import { purchaseService, vendorService } from '../../services/index.js';
import { formatCurrency } from '../../utils/format.js';
import { productUnits, productUnitList, convert, unitRate, allowsDecimal, unitShort, compatible } from '../../utils/units.js';

// Shared by Purchase Entry and Purchase Orders: the purchase lines editor and the supplier picker.
// Units: a line can be entered in any unit the product converts to (kg, g, box, bundle...). Default = the product's
// purchase unit, else its stock unit. Default rate = the product's own purchase rate for that unit, else its
// purchase price (per selling unit) converted to the unit.
export function defaultUnit(product, units) {
  if (!units.size) return '';
  const { baseUnit } = productUnits(product, units);
  return product.purchaseUnit && units.has(product.purchaseUnit) && compatible(product.purchaseUnit, baseUnit, units, product) ? product.purchaseUnit : baseUnit;
}
export function defaultRate(product, unit, units) {
  const own = unitRate(product, unit, 'purchasePrice');
  if (own !== null) return own;
  if (!(product.purchasePrice > 0) || !units.size) return '';
  const per = convert(1, unit, productUnits(product, units).sellingUnit, units, product);
  return Number.isNaN(per) ? '' : Math.round(product.purchasePrice * per * 100) / 100;
}

let uidSeq = 0;
export const newUid = () => `l${++uidSeq}`;
const n = (v) => Number(v) || 0;
// Rate after the line discount, rounded like the server (4 decimals); amount and GST rounded to paise.
export const netRate = (l) => Math.round(n(l.unitPrice) * (1 - n(l.discountPercent) / 100) * 10000) / 10000;
const r2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
export const lineAmount = (l) => r2(n(l.quantity) * netRate(l));
export const lineTax = (l) => r2((lineAmount(l) * n(l.gstRate)) / 100);
export const lineTotal = (l) => r2(lineAmount(l) + lineTax(l));
export const fmtRate = (v) => (v === null || v === undefined ? '-' : formatCurrency(v));

// Lines editor: product + brand (optional) + quantity + rate per piece; amount = qty x rate (+ GST).
export function PurchaseLines({ lines, setLines, units, withDiscount = false, showTotals = true }) {
  const [newBrand, setNewBrand] = useState({}); // uid -> typed brand name

  async function addProduct(product) {
    const uid = newUid();
    const unit = defaultUnit(product, units);
    setLines((prev) => [...prev, { uid, product, brand: '', brandOptions: [], unit, quantity: 1, unitPrice: unit ? defaultRate(product, unit, units) : (product.purchasePrice || ''), discountPercent: '', gstRate: product.gstRate || 0 }]);
    loadBrands(uid, product._id);
  }

  async function loadBrands(uid, productId) {
    try {
      const res = await purchaseService.productBrands(productId);
      setLines((prev) => prev.map((l) => (l.uid === uid ? { ...l, brandOptions: res.data } : l)));
    } catch { /* brand list is optional */ }
  }

  const patch = (uid, p) => setLines((prev) => prev.map((l) => (l.uid === uid ? { ...l, ...p } : l)));

  function pickBrand(line, value) {
    if (value === '__new') { setNewBrand((s) => ({ ...s, [line.uid]: '' })); return; }
    const info = line.brandOptions.find((b) => String(b.brandId) === value);
    // Each brand keeps its own rate: start from the last rate paid for that brand.
    patch(line.uid, { brand: value, ...(info?.lastRate && !n(line.unitPrice) ? { unitPrice: info.lastRate } : {}) });
  }

  async function createBrand(line) {
    const name = (newBrand[line.uid] || '').trim();
    if (!name) return;
    try {
      const res = await purchaseService.quickBrand(name, line.product._id);
      const opt = { brandId: res.data._id, brandName: res.data.name, stock: 0 };
      setLines((prev) => prev.map((l) => (l.uid === line.uid
        ? { ...l, brand: res.data._id, brandOptions: l.brandOptions.some((b) => String(b.brandId) === res.data._id) ? l.brandOptions : [...l.brandOptions, opt] }
        : l)));
      setNewBrand((s) => { const c = { ...s }; delete c[line.uid]; return c; });
      toast.success(res.existing ? `Using existing brand "${res.data.name}".` : `Brand "${res.data.name}" added.`);
    } catch (err) { toast.error(err.message); }
  }

  function anotherBrand(line) {
    const uid = newUid();
    setLines((prev) => {
      const i = prev.findIndex((l) => l.uid === line.uid);
      const copy = { uid, product: line.product, brand: '', brandOptions: line.brandOptions, unit: line.unit, quantity: 1, unitPrice: '', discountPercent: '', gstRate: line.gstRate };
      return [...prev.slice(0, i + 1), copy, ...prev.slice(i + 1)];
    });
  }

  const subtotal = r2(lines.reduce((s, l) => s + lineAmount(l), 0));
  const total = r2(lines.reduce((s, l) => s + lineTotal(l), 0));
  const inputCls = 'rounded border px-1.5 py-1 text-xs w-full';
  const inputStyle = { borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)', color: 'var(--text-primary)' };

  return (
    <div className="space-y-2">
      <div>
        <span className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>Add Products</span>
        <ProductPicker onSelect={addProduct} allowCreate placeholder="Search a product, or type a new product name..." />
      </div>
      {lines.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="text-[11px] uppercase" style={{ color: 'var(--text-muted)' }}>
                <th className="text-left py-1 font-semibold">Product</th>
                <th className="text-left font-semibold w-40">Brand</th>
                <th className="text-right font-semibold w-20">Qty</th>
                <th className="text-left font-semibold w-28">Unit</th>
                <th className="text-right font-semibold w-24">Rate / unit</th>
                {withDiscount && <th className="text-right font-semibold w-16">Disc %</th>}
                <th className="text-right font-semibold w-16">GST %</th>
                <th className="text-right font-semibold w-28">Amount</th>
                <th className="w-14" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const info = l.brandOptions.find((b) => String(b.brandId) === String(l.brand));
                return (
                  <tr key={l.uid} className="align-top" style={{ borderTop: '1px solid var(--border-subtle)' }}>
                    <td className="py-2 pr-2">
                      <div className="font-medium truncate max-w-[280px]" title={l.product.name}>{l.product.name}</div>
                      {info && (
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Stock {info.stock ?? 0}{info.lastRate ? ` · last ${formatCurrency(info.lastRate)}` : ''}{info.lastVendor ? ` · ${info.lastVendor}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-2">
                      {newBrand[l.uid] !== undefined ? (
                        <div className="flex gap-1">
                          <input autoFocus value={newBrand[l.uid]} placeholder="Brand name" onChange={(e) => setNewBrand((s) => ({ ...s, [l.uid]: e.target.value }))}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); createBrand(l); } if (e.key === 'Escape') setNewBrand((s) => { const c = { ...s }; delete c[l.uid]; return c; }); }}
                            className={inputCls} style={inputStyle} />
                          <button type="button" onClick={() => createBrand(l)} className="px-1.5 rounded border text-xs" style={inputStyle}>Add</button>
                        </div>
                      ) : (
                        <select value={l.brand ? String(l.brand) : ''} onChange={(e) => pickBrand(l, e.target.value)} className={inputCls} style={inputStyle} aria-label="Brand">
                          <option value="">No brand</option>
                          {l.brandOptions.map((b) => <option key={String(b.brandId)} value={String(b.brandId)}>{b.brandName}</option>)}
                          <option value="__new">+ New brand...</option>
                        </select>
                      )}
                    </td>
                    <td className="py-2 pr-2">
                      <input type="number" min={0} step={allowsDecimal(units.get(l.unit)) ? 'any' : 1} value={l.quantity} onChange={(e) => patch(l.uid, { quantity: e.target.value })} className={`${inputCls} text-right`} style={inputStyle} aria-label="Quantity" />
                      {(() => {
                        if (!units.size || !l.unit) return null;
                        const base = productUnits(l.product, units).baseUnit;
                        const q = Number(l.quantity);
                        if (base === l.unit || !(q > 0)) return null;
                        const b = convert(q, l.unit, base, units, l.product);
                        return Number.isNaN(b) ? null : <div className="text-[11px] text-right" style={{ color: 'var(--text-muted)' }}>= {b} {unitShort(base, units, b)}</div>;
                      })()}
                    </td>
                    <td className="py-2 pr-2">
                      <select value={l.unit || ''} onChange={(e) => patch(l.uid, { unit: e.target.value, unitPrice: defaultRate(l.product, e.target.value, units) || l.unitPrice })}
                        className={inputCls} style={inputStyle} aria-label="Unit">
                        {(units.size ? productUnitList(l.product, units) : [l.unit]).filter(Boolean).map((u) => <option key={u} value={u}>{units.get(u)?.label || u}</option>)}
                      </select>
                    </td>
                    <td className="py-2 pr-2"><input type="number" min={0} step="0.01" value={l.unitPrice} placeholder="0.00" onChange={(e) => patch(l.uid, { unitPrice: e.target.value })} className={`${inputCls} text-right`} style={inputStyle} aria-label="Rate per piece" /></td>
                    {withDiscount && <td className="py-2 pr-2"><input type="number" min={0} max={100} step="any" value={l.discountPercent ?? ''} placeholder="0" onChange={(e) => patch(l.uid, { discountPercent: e.target.value })} className={`${inputCls} text-right`} style={inputStyle} aria-label="Discount %" /></td>}
                    <td className="py-2 pr-2"><input type="number" min={0} max={100} step="any" value={l.gstRate} onChange={(e) => patch(l.uid, { gstRate: e.target.value })} className={`${inputCls} text-right`} style={inputStyle} aria-label="GST %" /></td>
                    <td className="py-2 pr-2 text-right tabular-nums">
                      <div>{formatCurrency(lineAmount(l))}</div>
                      {n(l.gstRate) > 0 && <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{formatCurrency(lineTotal(l))} incl. GST</div>}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <button type="button" title="Add the same product under another brand" onClick={() => anotherBrand(l)} className="p-1 text-graphite-400 hover:text-gold-700"><Copy size={13} /></button>
                      <button type="button" title="Remove line" onClick={() => setLines((prev) => prev.filter((p) => p.uid !== l.uid))} className="p-1 text-graphite-400 hover:text-rose-500"><X size={14} /></button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {showTotals && lines.length > 0 && (
        <div className="flex justify-end gap-6 text-sm pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <span>Lines: <strong>{lines.length}</strong></span>
          <span>Amount: <strong>{formatCurrency(subtotal)}</strong></span>
          <span>GST: <strong>{formatCurrency(total - subtotal)}</strong></span>
          <span>Total: <strong>{formatCurrency(total)}</strong></span>
        </div>
      )}
    </div>
  );
}

// Supplier picker with "new supplier" entry (name required; mobile and GSTIN optional).
export function VendorField({ vendors, value, onChange, onCreated }) {
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', gstin: '' });
  const [saving, setSaving] = useState(false);
  const selected = vendors.find((v) => v._id === value);

  async function save() {
    if (!form.name.trim()) { toast.error('Enter the supplier name.'); return; }
    setSaving(true);
    try {
      const res = await vendorService.quick({ name: form.name, phone: form.phone || undefined, gstin: form.gstin || undefined });
      toast.success(res.existing ? res.message : `Supplier "${res.data.name}" added.`);
      onCreated(res.data);
      setAdding(false); setForm({ name: '', phone: '', gstin: '' });
    } catch (err) { toast.error(err.message); } finally { setSaving(false); }
  }

  if (adding) {
    return (
      <div className="p-3 rounded-lg border space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>New supplier</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <Input label="Supplier name" required value={form.name} onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))} autoFocus />
          <Input label="Mobile (optional)" value={form.phone} onChange={(e) => setForm((s) => ({ ...s, phone: e.target.value }))} />
          <Input label="GSTIN (optional)" value={form.gstin} onChange={(e) => setForm((s) => ({ ...s, gstin: e.target.value }))} />
        </div>
        <div className="flex gap-2 justify-end">
          <Button size="sm" variant="outline" onClick={() => setAdding(false)}>Cancel</Button>
          <Button size="sm" onClick={save} loading={saving}>Save Supplier</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-end gap-2">
      <div className="flex-1">
        <Select label="Supplier" required value={value} onChange={(e) => onChange(e.target.value)}
          hint={selected && selected.verificationStatus !== 'verified' ? 'Not verified by an admin yet (shown as a badge only - purchases still work).' : undefined}>
          <option value="">Select supplier</option>
          {vendors.map((v) => <option key={v._id} value={v._id}>{v.name}{v.verificationStatus !== 'verified' ? ' (not verified)' : ''}</option>)}
        </Select>
      </div>
      <Button variant="outline" icon={Plus} onClick={() => setAdding(true)}>New Supplier</Button>
    </div>
  );
}


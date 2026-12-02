import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import { X } from 'lucide-react';
import { PageHeader, DataTable, Button, Select, Input, Textarea, SearchBox } from '../../components/ui/index.js';
import ProductPicker from '../../components/ProductPicker.jsx';
import StockUpload from '../../components/inventory/StockUpload.jsx';
import { ExcelImportExport } from '../../components/ExcelImportExport.jsx';
import { inventoryService, vendorService } from '../../services/index.js';
import { useFieldRules } from '../../hooks/useFieldRules.js';
import { useDebounce } from '../../hooks/useDebounce.js';
import { formatCurrency, formatDate, formatDateTime } from '../../utils/format.js';

// Inventory > Stock Entry: add or adjust stock by hand (Opening Stock, Stock Addition, Stock Adjustment, Damaged Stock),
// or in bulk from Excel. Every entry updates the available stock at once and is kept in the stock movement history.
const TYPES = [
  { value: 'opening', label: 'Opening Stock', hint: 'Stock you already had when you started.', sign: 1 },
  { value: 'addition', label: 'Stock Addition', hint: 'New stock received - added to current stock.', sign: 1 },
  { value: 'adjustment', label: 'Stock Adjustment', hint: 'Count correction: positive adds, negative reduces.', sign: 0 },
  { value: 'damaged', label: 'Damaged Stock', hint: 'Taken out of sellable stock as damaged.', sign: -1 },
];
const TYPE_TONE = { 'Opening Stock': 'bg-sky-100 text-sky-700', 'Stock Addition': 'bg-emerald-100 text-emerald-700', 'Stock Adjustment': 'bg-amber-100 text-amber-700', 'Damaged Stock': 'bg-rose-100 text-rose-700', 'Expiry Write-off': 'bg-rose-100 text-rose-700' };
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const newRequestId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const qtyText = (v) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const EMPTY = { entryType: 'addition', quantity: '', unitCost: '', supplier: '', date: today(), notes: '' };

export function StockAdjustment() {
  const [product, setProduct] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [requestId, setRequestId] = useState(newRequestId);
  const [saving, setSaving] = useState(false);
  const [vendors, setVendors] = useState([]);
  const { req } = useFieldRules();

  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState(null);
  const [typeFilter, setTypeFilter] = useState('');
  const [search, setSearch] = useState('');
  const debounced = useDebounce(search);

  useEffect(() => { vendorService.forPurchase().then((r) => setVendors(r.data || [])).catch(() => {}); }, []);
  const load = useCallback(() => {
    setLoading(true);
    inventoryService.stockEntries({ type: typeFilter || undefined, search: debounced || undefined, page, limit: 15 })
      .then((r) => { setRows(r.data); setPagination(r.pagination); })
      .catch((e) => toast.error(e.message))
      .finally(() => setLoading(false));
  }, [typeFilter, debounced, page]);
  useEffect(load, [load]);

  const type = TYPES.find((t) => t.value === form.entryType);
  const set = (k) => (e) => setForm((s) => ({ ...s, [k]: e.target.value }));
  const q = Number(form.quantity);
  const delta = !form.quantity || Number.isNaN(q) ? 0 : type.sign === -1 ? -Math.abs(q) : q;
  const after = product ? (product.stock || 0) + delta : null;
  const needsReason = ['adjustment', 'damaged'].includes(form.entryType) && req('stockAdjustment', 'reason');

  async function handleSubmit(e) {
    e.preventDefault();
    if (!product) { toast.error('Search and select a product.'); return; }
    if (!form.quantity || Number.isNaN(q) || q === 0) { toast.error('Enter a quantity.'); return; }
    if (type.sign !== 0 && q < 0) { toast.error(`${type.label} quantity must be more than zero.`); return; }
    if (after < 0) { toast.error(`Only ${qtyText(product.stock)} in stock - stock cannot go below zero.`); return; }
    setSaving(true);
    try {
      const res = await inventoryService.stockEntry({
        product: product._id, entryType: form.entryType, quantity: q, unitCost: form.unitCost === '' ? undefined : Number(form.unitCost),
        supplier: form.supplier || undefined, date: form.date, notes: form.notes.trim() || undefined, requestId,
      });
      if (res.duplicate) toast(res.message); else toast.success(`${res.message} ${product.name}: ${qtyText(res.data.currentStock)} in stock.`);
      setProduct(null); setForm({ ...EMPTY, entryType: form.entryType, date: form.date }); setRequestId(newRequestId());
      setPage(1); load();
    } catch (err) { toast.error(err.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <PageHeader title="Stock Entry" subtitle="Add opening stock, new stock, corrections and damaged stock. Stock updates immediately."
        crumbs={[{ label: 'Inventory' }, { label: 'Stock Entry' }]} actions={<div className="flex flex-wrap gap-2"><StockUpload onImported={load} /><ExcelImportExport kind="stock" onImported={load} /></div>} />

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <form onSubmit={handleSubmit} className="xl:col-span-1 surface-card rounded-xl2 shadow-premium p-6 space-y-4 h-fit">
          <h3 className="font-display text-base font-semibold">New Stock Entry</h3>
          <div>
            <span className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>Product <span className="text-rose-500">*</span></span>
            {!product ? <ProductPicker onSelect={setProduct} placeholder="Search by name, SKU or barcode..." /> : (
              <div className="rounded-lg border px-3 py-2.5 text-sm" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex justify-between gap-2">
                  <span className="font-medium">{product.name}</span>
                  <button type="button" onClick={() => setProduct(null)} aria-label="Change product" className="opacity-60 hover:opacity-100"><X size={15} /></button>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 mt-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  <dt>SKU</dt><dd className="font-mono text-right">{product.sku || '-'}</dd>
                  <dt>Barcode</dt><dd className="font-mono text-right">{product.barcode || '-'}</dd>
                  <dt>Category</dt><dd className="text-right">{product.category?.name || '-'}</dd>
                  <dt>Current stock</dt><dd className="text-right font-semibold" style={{ color: 'var(--text-primary)' }}>{qtyText(product.stock)} {product.baseUnit || product.unit || ''}</dd>
                </dl>
              </div>
            )}
          </div>
          <div>
            <Select label="Stock Entry Type" value={form.entryType} onChange={set('entryType')}>
              {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{type.hint}</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label={`Quantity${product?.baseUnit ? ` (${product.baseUnit})` : ''}`} required type="number" step="any" value={form.quantity} onChange={set('quantity')}
              placeholder={type.sign === 0 ? 'e.g. -2 or 5' : 'e.g. 10'} />
            <Input label="Purchase Price" type="number" step="any" min="0" value={form.unitCost} onChange={set('unitCost')} placeholder={product?.purchasePrice ? String(product.purchasePrice) : 'Optional'} disabled={['adjustment', 'damaged'].includes(form.entryType)} />
          </div>
          {product && form.quantity && !Number.isNaN(q) && (
            <div className={clsx('text-xs rounded-lg px-3 py-2', after < 0 ? 'bg-rose-50 text-rose-700' : 'bg-gold-50 text-gold-800')}>
              Stock after this entry: <strong>{qtyText(product.stock)} {delta >= 0 ? '+' : '-'} {qtyText(Math.abs(delta))} = {qtyText(after)}</strong>{after < 0 ? ' - not allowed (stock cannot go below zero)' : ''}
            </div>
          )}
          <Select label="Supplier (optional)" value={form.supplier} onChange={set('supplier')}>
            <option value="">- None -</option>
            {vendors.map((v) => <option key={v._id} value={v._id}>{v.name}</option>)}
          </Select>
          <Input label="Entry Date" type="date" value={form.date} max={today()} onChange={set('date')} required />
          <Textarea label={`Notes / Reason${needsReason ? '' : ' (optional)'}`} required={needsReason} rows={2} maxLength={400} value={form.notes} onChange={set('notes')} />
          <Button type="submit" className="w-full" loading={saving}>Save Stock Entry</Button>
        </form>

        <div className="xl:col-span-2 space-y-3">
          <div className="flex flex-wrap items-center gap-2 justify-between">
            <h3 className="font-display text-base font-semibold">Stock Movement History</h3>
            <div className="flex flex-wrap gap-2">
              <select value={typeFilter} onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }} className="rounded-lg border px-2.5 py-2 text-sm" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}>
                <option value="">All entry types</option>
                {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
              <SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Product, SKU, supplier..." className="w-56" />
            </div>
          </div>
          <DataTable
            loading={loading} rows={rows} emptyTitle="No stock entries yet."
            pagination={pagination ? { ...pagination, onPageChange: setPage } : null}
            columns={[
              { key: 'createdAt', header: 'Entry date', render: (r) => <span className="text-xs whitespace-nowrap">{formatDate(r.createdAt)}</span> },
              { key: 'product', header: 'Product', render: (r) => <span className="text-xs"><span className="font-medium">{r.product?.name || '-'}</span><br /><span className="font-mono" style={{ color: 'var(--text-muted)' }}>{r.product?.sku}</span></span> },
              { key: 'category', header: 'Category', render: (r) => <span className="text-xs">{r.product?.category?.name || '-'}</span> },
              { key: 'entryType', header: 'Type', render: (r) => <span className={clsx('text-[11px] px-2 py-0.5 rounded-full whitespace-nowrap', TYPE_TONE[r.entryType])}>{r.entryType}</span> },
              { key: 'quantity', header: 'Qty', render: (r) => <span className={clsx('font-medium', r.quantity < 0 ? 'text-rose-600' : 'text-emerald-600')}>{r.quantity > 0 ? '+' : ''}{qtyText(r.quantity)}</span> },
              { key: 'unitCost', header: 'Price', render: (r) => (r.unitCost ? formatCurrency(r.unitCost) : '-') },
              { key: 'supplierName', header: 'Supplier', render: (r) => <span className="text-xs">{r.supplierName || '-'}</span> },
              { key: 'user', header: 'By / recorded', render: (r) => <span className="text-xs whitespace-nowrap">{r.user?.name || '-'}<br /><span style={{ color: 'var(--text-muted)' }}>{formatDateTime(r.recordedAt || r.createdAt)}</span></span> },
              { key: 'notes', header: 'Notes', render: (r) => <span className="text-xs">{[r.referenceNumber, r.notes].filter(Boolean).join(' - ') || '-'}</span> },
            ]}
          />
        </div>
      </div>
    </div>
  );
}

export default StockAdjustment;

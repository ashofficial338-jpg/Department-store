import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Save, Pencil, Ban, RotateCcw, Wallet, X } from 'lucide-react';
import { PageHeader, DataTable, Button, StatusBadge, Modal, Input, SearchBox } from '../../components/ui/index.js';
import { PurchaseLines, VendorField, lineAmount, lineTotal, newUid } from '../../components/purchasing/PurchaseLines.jsx';
import { VendorName } from '../../components/vendors/VendorStatus.jsx';
import { purchaseService, vendorService, productService } from '../../services/index.js';
import { formatCurrency, formatDate } from '../../utils/format.js';
import { toUnitMap } from '../../utils/units.js';
import { idOf } from '../../utils/lines.js';
import { PrintButton } from '../../components/DocumentPreview.jsx';
import { ExcelImportExport } from '../../components/ExcelImportExport.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { isAdmin } from '../../utils/permissions.js';

// Purchase Entry: the one screen for buying goods. Supplier + products + quantity + rate (+ discount %, GST %)
// + amount paid -> Save. The server books the order, the supplier bill and the goods-in (stock) together, so
// stock, batches, supplier balance, purchase rates, accounts and reports all update from this one entry.
const PAY_METHODS = [['cash', 'Cash'], ['upi', 'UPI'], ['bank_transfer', 'Bank'], ['card', 'Card']];
const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);

function MethodChips({ value, onChange }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {PAY_METHODS.map(([m, label]) => (
        <button key={m} type="button" onClick={() => onChange(m)}
          className={`px-3 h-8 rounded-full text-xs font-medium border transition-colors ${value === m ? 'bg-gold-600 text-white border-transparent' : 'hover:bg-gold-50'}`}
          style={value === m ? {} : { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function PurchaseEntry() {
  const { user } = useAuth();
  const admin = isAdmin(user);
  const [units, setUnits] = useState(new Map());
  const [vendors, setVendors] = useState([]);

  // ----- form
  const [vendor, setVendor] = useState('');
  const [billNo, setBillNo] = useState('');
  const [billDate, setBillDate] = useState(today());
  const [lines, setLines] = useState([]);
  const [paid, setPaid] = useState('');
  const [method, setMethod] = useState('cash');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(null); // the purchase being edited (admin)

  // ----- list
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState(null);
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [returnQty, setReturnQty] = useState(null); // { [lineKey]: qty } while the return form is open
  const [cancelAsk, setCancelAsk] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    productService.units().then((r) => setUnits(toUnitMap(r.data))).catch(() => {});
    vendorService.forPurchase().then((r) => setVendors(r.data)).catch(() => {});
  }, []);

  const params = useMemo(() => ({ page, limit: 15, ...(search.trim() ? { search: search.trim() } : {}) }), [page, search]);
  function load() {
    setLoading(true);
    purchaseService.listInvoices(params).then((r) => { setRows(r.data); setPagination(r.pagination); })
      .catch((err) => toast.error(err.message)).finally(() => setLoading(false));
  }
  useEffect(() => { const t = setTimeout(load, search ? 300 : 0); return () => clearTimeout(t); }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const subtotal = r2(lines.reduce((s, l) => s + lineAmount(l), 0));
  const total = r2(lines.reduce((s, l) => s + lineTotal(l), 0));
  const alreadyPaid = editing ? r2(editing.amountPaid || 0) : 0;
  const paidNow = paid === '' ? 0 : Math.max(0, Number(paid) || 0);
  const balance = r2(total - alreadyPaid - paidNow);

  function resetForm() {
    setVendor(''); setBillNo(''); setBillDate(today()); setLines([]); setPaid(''); setMethod('cash'); setEditing(null);
  }

  async function save() {
    if (!vendor) { toast.error('Select the supplier (or add a new one).'); return; }
    if (!lines.length) { toast.error('Add at least one product.'); return; }
    for (const [i, l] of lines.entries()) {
      if (!(Number(l.quantity) > 0)) { toast.error(`Line ${i + 1} (${l.product.name}): enter the quantity.`); return; }
    }
    if (paidNow > r2(total - alreadyPaid) + 0.001) { toast.error('Amount paid is more than the purchase total.'); return; }
    const payload = {
      vendor,
      vendorInvoiceNumber: billNo.trim() || undefined,
      invoiceDate: billDate || undefined,
      items: lines.map((l) => ({
        product: l.product._id, brand: l.brand || undefined, unit: l.unit || undefined, quantity: Number(l.quantity),
        rate: l.unitPrice === '' ? 0 : Number(l.unitPrice), discountPercent: Number(l.discountPercent) || 0, gstRate: Number(l.gstRate) || 0,
      })),
      ...(paidNow > 0 ? { payNow: { amount: paidNow, method } } : {}),
    };
    setSaving(true);
    try {
      const res = editing ? await purchaseService.updateEntry(editing._id, payload) : await purchaseService.createEntry(payload);
      toast.success(res.message || `Purchase ${res.data.invoiceNumber} saved - stock and supplier balance updated.`);
      resetForm();
      setPage(1); load();
    } catch (err) { toast.error(err.message); } finally { setSaving(false); }
  }

  async function startEdit(inv) {
    setBusy(true);
    try {
      const full = (await purchaseService.getInvoice(inv._id)).data;
      const products = await Promise.all(full.items.map((it) => productService.getOne(idOf(it.product)).then((r) => r.data)));
      setVendor(idOf(full.vendor));
      setBillNo(full.vendorInvoiceNumber || '');
      setBillDate(full.invoiceDate ? String(full.invoiceDate).slice(0, 10) : today());
      setLines(full.items.map((it, i) => ({
        uid: newUid(), product: products[i], brand: idOf(it.brand) || '',
        brandOptions: it.brand?._id ? [{ brandId: it.brand._id, brandName: it.brand.name }] : [],
        unit: it.unit, quantity: it.quantity, unitPrice: it.listPrice ?? it.unitPrice, discountPercent: it.discountPercent || '', gstRate: it.gstRate || 0,
      })));
      setPaid(''); setEditing(full); setDetail(null);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  }

  async function openDetail(row) {
    setReturnQty(null); setCancelAsk(false); setCancelReason(''); setPayAmount(''); setPayMethod('cash');
    try { setDetail((await purchaseService.getInvoice(row._id)).data); } catch (err) { toast.error(err.message); }
  }
  const refreshDetail = async (id) => { setDetail((await purchaseService.getInvoice(id)).data); load(); };

  async function pay() {
    setBusy(true);
    try {
      await purchaseService.payInvoice(detail._id, { amount: Number(payAmount), method: payMethod });
      toast.success('Payment saved - supplier balance updated.');
      setPayAmount(''); await refreshDetail(detail._id);
    } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  }

  const lineKeyOf = (it) => `${idOf(it.product)}|${idOf(it.brand) || ''}`;
  async function sendReturn() {
    const items = detail.items
      .map((it) => ({ it, q: Number(returnQty[lineKeyOf(it)]) || 0 }))
      .filter((x) => x.q > 0)
      .map(({ it, q }) => ({ product: idOf(it.product), brand: idOf(it.brand) || null, quantity: q }));
    if (!items.length) { toast.error('Enter the quantity to return for at least one item.'); return; }
    setBusy(true);
    try {
      const res = await purchaseService.returnEntry(detail._id, { items });
      if (res.warning) toast(res.warning, { icon: '⚠️', duration: 8000 }); else toast.success(`Return ${res.data.returnNumber} saved - stock and supplier balance reduced.`);
      setReturnQty(null); await refreshDetail(detail._id);
    } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  }

  async function cancelEntry() {
    setBusy(true);
    try {
      const res = await purchaseService.cancelEntry(detail._id, { reason: cancelReason || undefined });
      toast.success(res.message);
      setCancelAsk(false); await refreshDetail(detail._id);
    } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  }

  const columns = [
    { key: 'date', header: 'Date', render: (r) => formatDate(r.invoiceDate || r.createdAt) },
    { key: 'invoiceNumber', header: 'Purchase #', render: (r) => <span className="font-medium">{r.invoiceNumber}</span> },
    { key: 'vendor', header: 'Supplier', render: (r) => <VendorName vendor={r.vendor} /> },
    { key: 'bill', header: 'Bill No.', render: (r) => r.vendorInvoiceNumber || '-' },
    { key: 'total', header: 'Total', render: (r) => formatCurrency(r.grandTotal) },
    { key: 'paid', header: 'Paid', render: (r) => formatCurrency(r.amountPaid || 0) },
    { key: 'due', header: 'Balance', render: (r) => (r.status === 'cancelled' ? '-' : <span className={r.due > 0 ? 'text-rose-600 font-medium' : ''}>{formatCurrency(r.due)}</span>) },
    { key: 'status', header: 'Status', render: (r) => (r.status === 'cancelled' ? <StatusBadge status="cancelled" /> : r.status === 'received' ? <StatusBadge status="completed" /> : <StatusBadge status={r.status} />) },
  ];

  const canChange = detail && admin && detail.entryType === 'entry' && detail.status !== 'cancelled' && !(detail.returnedAmount > 0);
  const returnable = detail && detail.status !== 'cancelled' && detail.items.some((it) => (it.receivedQuantity || 0) > (it.returnedQuantity || 0));
  const muted = { color: 'var(--text-muted)' };

  return (
    <div>
      <PageHeader
        title="Purchase Entry"
        subtitle="Enter what you bought once. Stock, supplier balance, purchase rates, accounts and reports update automatically."
        crumbs={[{ label: 'Daily Entry' }, { label: 'Purchase Entry' }]}
        actions={<ExcelImportExport kind="purchase" onImported={() => { setPage(1); load(); }} />}
      />

      <div className="surface-card rounded-xl p-4 sm:p-5 space-y-4 mb-6">
        {editing && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}>
            <span>Editing <strong>{editing.invoiceNumber}</strong> - saving replaces it (stock and balances are adjusted).{alreadyPaid > 0 ? ` ${formatCurrency(alreadyPaid)} already paid carries over.` : ''}</span>
            <button type="button" onClick={resetForm} className="inline-flex items-center gap-1 text-xs underline"><X size={13} /> Stop editing</button>
          </div>
        )}
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_200px_170px] gap-3 items-end">
          <VendorField vendors={vendors} value={vendor} onChange={setVendor}
            onCreated={(v) => { setVendors((prev) => (prev.some((x) => x._id === v._id) ? prev : [...prev, v].sort((a, b) => a.name.localeCompare(b.name)))); setVendor(v._id); }} />
          <Input label="Supplier bill no. (optional)" value={billNo} onChange={(e) => setBillNo(e.target.value)} />
          <Input label="Bill date" type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
        </div>

        <PurchaseLines lines={lines} setLines={setLines} units={units} withDiscount showTotals={false} />

        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="space-y-2">
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-40">
                <Input label={editing && alreadyPaid > 0 ? 'Pay more now' : 'Amount paid now'} type="number" min={0} step="any" placeholder="0 = on credit" value={paid} onChange={(e) => setPaid(e.target.value)} />
              </div>
              <MethodChips value={method} onChange={setMethod} />
            </div>
            <div className="flex gap-3 text-xs">
              <button type="button" className="underline" style={muted} onClick={() => setPaid(String(r2(total - alreadyPaid)))}>Paid in full</button>
              <button type="button" className="underline" style={muted} onClick={() => setPaid('')}>On credit</button>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-end gap-4">
            <div className="text-sm tabular-nums sm:min-w-[220px]" style={{ color: 'var(--text-secondary)' }}>
              <div className="flex justify-between gap-6"><span>Amount</span><span>{formatCurrency(subtotal)}</span></div>
              <div className="flex justify-between gap-6"><span>GST</span><span>{formatCurrency(r2(total - subtotal))}</span></div>
              {alreadyPaid > 0 && <div className="flex justify-between gap-6"><span>Paid earlier</span><span>{formatCurrency(alreadyPaid)}</span></div>}
              <div className="flex justify-between gap-6 mt-1 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <span className="text-xs uppercase tracking-wide self-center" style={muted}>Total</span>
                <span className="text-2xl font-bold" style={{ color: 'var(--text-primary)' }}>{formatCurrency(total)}</span>
              </div>
              {lines.length > 0 && <div className={`text-right text-xs mt-0.5 ${balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{balance > 0 ? `${formatCurrency(balance)} added to supplier balance` : 'Fully paid'}</div>}
            </div>
            <Button icon={Save} onClick={save} loading={saving} disabled={!lines.length}>{editing ? 'Save Changes' : 'Save Purchase'}</Button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>Purchases</h2>
        <div className="w-full sm:w-72"><SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Purchase #, supplier, bill no..." /></div>
      </div>
      <DataTable columns={columns} rows={rows} loading={loading} onRowClick={openDetail}
        emptyTitle="No purchases yet." emptyDescription="Save your first purchase above - it appears here."
        pagination={pagination ? { ...pagination, onPageChange: setPage } : null} />

      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail ? `Purchase ${detail.invoiceNumber}` : ''} size="lg">
        {detail && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div><div className="text-xs" style={muted}>Supplier</div><VendorName vendor={detail.vendor} /></div>
              <div><div className="text-xs" style={muted}>Supplier bill</div>{detail.vendorInvoiceNumber || '-'}</div>
              <div><div className="text-xs" style={muted}>Date</div>{formatDate(detail.invoiceDate || detail.createdAt)}</div>
              <div><div className="text-xs" style={muted}>Status</div><StatusBadge status={detail.status === 'received' ? 'completed' : detail.status} /></div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[560px]">
                <thead><tr className="text-[11px] uppercase text-left" style={muted}>
                  <th className="py-1">Product</th><th>Qty</th><th className="text-right">Rate</th><th className="text-right">GST</th><th className="text-right">Amount</th>{returnQty && <th className="text-right w-28">Return qty</th>}
                </tr></thead>
                <tbody>
                  {detail.items.map((it) => {
                    const left = (it.receivedQuantity || 0) - (it.returnedQuantity || 0);
                    return (
                      <tr key={lineKeyOf(it)} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                        <td className="py-1.5">{it.product?.name}{it.brand?.name ? <span style={muted}> · {it.brand.name}</span> : ''}</td>
                        <td>{it.quantity} {it.unit || ''}{it.returnedQuantity > 0 ? <span className="text-xs text-rose-600"> (returned {it.returnedQuantity})</span> : ''}</td>
                        <td className="text-right">{formatCurrency(it.unitPrice)}{it.discountPercent > 0 ? <span className="text-xs" style={muted}> ({formatCurrency(it.listPrice)} - {it.discountPercent}%)</span> : ''}</td>
                        <td className="text-right">{it.gstRate || 0}%</td>
                        <td className="text-right">{formatCurrency(it.totalAmount)}</td>
                        {returnQty && (
                          <td className="text-right">
                            <input type="number" min={0} max={left} step="any" disabled={left <= 0} placeholder={left > 0 ? `max ${left}` : '-'}
                              value={returnQty[lineKeyOf(it)] ?? ''} onChange={(e) => setReturnQty((s) => ({ ...s, [lineKeyOf(it)]: e.target.value }))}
                              className="w-24 rounded border px-1.5 py-1 text-xs text-right" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }} />
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap justify-end gap-6 tabular-nums">
              <span>Total <strong>{formatCurrency(detail.grandTotal)}</strong></span>
              {detail.returnedAmount > 0 && <span>Returned <strong>{formatCurrency(detail.returnedAmount)}</strong></span>}
              <span>Paid <strong>{formatCurrency(detail.amountPaid || 0)}</strong></span>
              {detail.status !== 'cancelled' && <span>Balance <strong className={detail.due > 0 ? 'text-rose-600' : ''}>{formatCurrency(detail.due)}</strong></span>}
            </div>
            {detail.status === 'cancelled' && (
              <div className="rounded-lg px-3 py-2 text-xs" style={{ background: 'var(--bg-surface-muted)' }}>
                Cancelled{detail.replacedBy ? ' - replaced by an edited purchase' : ''}. Its stock and supplier balance were reversed.
              </div>
            )}

            {detail.status !== 'cancelled' && detail.due > 0 && !returnQty && !cancelAsk && (
              <div className="flex flex-wrap items-end gap-3 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="w-36"><Input label="Pay supplier" type="number" min={0} step="any" placeholder={String(detail.due)} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} /></div>
                <MethodChips value={payMethod} onChange={setPayMethod} />
                <Button size="sm" icon={Wallet} onClick={pay} loading={busy} disabled={!(Number(payAmount) > 0)}>Save Payment</Button>
              </div>
            )}

            {cancelAsk && (
              <div className="space-y-2 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <p>Cancel {detail.invoiceNumber}? Its stock is taken back out and the supplier balance is reduced. This cannot be undone.</p>
                <Input label="Reason (optional)" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="outline" onClick={() => setCancelAsk(false)}>Keep it</Button>
                  <Button size="sm" variant="danger" onClick={cancelEntry} loading={busy}>Cancel Purchase</Button>
                </div>
              </div>
            )}

            {!cancelAsk && (
              <div className="flex flex-wrap justify-end gap-2 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                {returnQty ? (
                  <>
                    <Button size="sm" variant="outline" onClick={() => setReturnQty(null)}>Back</Button>
                    <Button size="sm" icon={RotateCcw} onClick={sendReturn} loading={busy}>Return to Supplier</Button>
                  </>
                ) : (
                  <>
                    <PrintButton kind="invoice" id={detail._id} title={`Purchase ${detail.invoiceNumber}`} />
                    {returnable && <Button size="sm" variant="outline" icon={RotateCcw} onClick={() => setReturnQty({})}>Return Goods</Button>}
                    {canChange && <Button size="sm" variant="outline" icon={Pencil} onClick={() => startEdit(detail)} loading={busy}>Edit</Button>}
                    {canChange && <Button size="sm" variant="outline" icon={Ban} onClick={() => setCancelAsk(true)}>Cancel</Button>}
                  </>
                )}
              </div>
            )}
            {detail.entryType !== 'entry' && detail.status !== 'cancelled' && (
              <p className="text-xs" style={muted}>Made through Purchase Order / Invoice / Inward DC (Advanced) - correct it with a return.</p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

export default PurchaseEntry;

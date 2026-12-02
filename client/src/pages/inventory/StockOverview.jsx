import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import { Boxes, IndianRupee, AlertTriangle, PackageX, CalendarClock, CalendarX2, ArrowDownToLine, ArrowUpFromLine, FileSpreadsheet, FileType2, RefreshCw } from 'lucide-react';
import { PageHeader, DataTable, SearchBox, Button } from '../../components/ui/index.js';
import { FilterBar } from '../../components/ui/FilterBar.jsx';
import { inventoryService } from '../../services/index.js';
import { useDebounce } from '../../hooks/useDebounce.js';
import { useLiveRefresh } from '../../hooks/useLiveRefresh.js';
import { formatCurrency, formatDate, formatDateTime, formatNumber } from '../../utils/format.js';

// Inventory > Stock Overview: live dashboard (cards, products to reorder, expiring batches, today's movements) and
// the stock / inward / outward tables. Every number comes from the same service as Low Stock, Expiry Management and
// Stock Reports, and the screen reloads by itself after any sale, purchase, return or stock entry.
const TABS = [
  { key: 'stock', label: 'Stock' },
  { key: 'in', label: 'Inward Movements' },
  { key: 'out', label: 'Outward Movements' },
];
const TYPE_LABEL = {
  inward_dc: 'Inward DC', outward_dc: 'Outward DC', purchase_receipt: 'Purchase Receipt', purchase_return: 'Purchase Return', purchase_cancel: 'Purchase Cancelled',
  sale: 'Sale', sale_return: 'Sales Return', stock_adjustment: 'Stock Adjustment', opening_stock: 'Opening Stock',
  damage: 'Damage', expiry_writeoff: 'Expiry Write-off', stock_transfer_in: 'Transfer In', stock_transfer_out: 'Transfer Out', extra_purchase: 'Extra Purchase',
};
const STATUS_TONE = { 'Out of Stock': 'bg-rose-100 text-rose-700', 'Low Stock': 'bg-amber-100 text-amber-700', 'In Stock': 'bg-emerald-100 text-emerald-700', Expired: 'bg-rose-100 text-rose-700', Critical: 'bg-rose-100 text-rose-700', Warning: 'bg-amber-100 text-amber-700', OK: 'bg-emerald-100 text-emerald-700' };
const qty = (v) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const Badge = ({ s }) => <span className={clsx('text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap', STATUS_TONE[s])}>{s}</span>;
const inputStyle = { borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' };

function Card({ icon: Icon, label, value, sub, tone, to }) {
  const body = (
    <div className={clsx('surface-card rounded-xl2 px-4 py-3.5 h-full', to && 'hover:shadow-premium transition-shadow')}>
      <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ color: 'var(--text-muted)' }}>
        {label}<Icon size={15} className={tone === 'bad' ? 'text-rose-500' : tone === 'warn' ? 'text-amber-500' : 'text-gold-600'} />
      </div>
      <div className={clsx('mt-1 text-xl font-semibold tabular-nums', tone === 'bad' && 'text-rose-600', tone === 'warn' && 'text-amber-600')} style={tone ? undefined : { color: 'var(--text-primary)' }}>{value}</div>
      {sub && <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{sub}</div>}
    </div>
  );
  return to ? <Link to={to} className="block">{body}</Link> : body;
}

function Dashboard() {
  const [d, setD] = useState(null);
  const load = useCallback(() => inventoryService.dashboard().then((r) => setD(r.data)).catch((e) => toast.error(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load);
  const c = d?.cards;
  const dash = '…';
  return (
    <div className="space-y-4 mb-6">
      <div className="grid grid-cols-2 md:grid-cols-4 2xl:grid-cols-8 gap-3">
        <Card icon={Boxes} label="Products" value={c ? formatNumber(c.products) : dash} sub={c ? `${qty(c.quantity)} units` : ''} to="/inventory/reports" />
        <Card icon={IndianRupee} label="Stock value" value={c ? formatCurrency(c.value) : dash} sub="at purchase price" to="/inventory/reports" />
        <Card icon={AlertTriangle} label="Low stock" value={c ? formatNumber(c.lowStock) : dash} tone={c?.lowStock ? 'warn' : undefined} sub="at / below minimum" to="/inventory/low-stock" />
        <Card icon={PackageX} label="Out of stock" value={c ? formatNumber(c.outOfStock) : dash} tone={c?.outOfStock ? 'bad' : undefined} sub={c ? `Reorder ${formatCurrency(c.reorderValue)}` : ''} to="/inventory/low-stock" />
        <Card icon={CalendarClock} label="Expiring 30 days" value={c ? formatNumber(c.expiringBatches) : dash} tone={c?.critical ? 'bad' : c?.expiringBatches ? 'warn' : undefined} sub={c ? `${c.critical} within 7 days` : ''} to="/inventory/expiry-management" />
        <Card icon={CalendarX2} label="Expired" value={c ? formatNumber(c.expiredBatches) : dash} tone={c?.expiredBatches ? 'bad' : undefined} sub={c ? formatCurrency(c.expiredValue) : ''} to="/inventory/expiry-management" />
        <Card icon={ArrowDownToLine} label="Inward today" value={c ? qty(c.todayIn.qty) : dash} sub={c ? `${c.todayIn.count} movements` : ''} />
        <Card icon={ArrowUpFromLine} label="Outward today" value={c ? qty(c.todayOut.qty) : dash} sub={c ? `${c.todayOut.count} movements` : ''} />
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <section className="surface-card rounded-xl2 p-4">
          <div className="flex justify-between items-center mb-2"><h3 className="font-display text-sm font-semibold">Needs reorder</h3><Link to="/inventory/low-stock" className="text-xs text-gold-700 hover:underline">View all</Link></div>
          {!d ? <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Loading…</p> : !d.lowStock.length ? <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Every product is above its minimum level.</p> : (
            <table className="w-full text-xs"><tbody>
              {d.lowStock.map((r) => (
                <tr key={r.productId} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                  <td className="py-1.5 pr-2"><div className="font-medium">{r.product}</div><div className="font-mono" style={{ color: 'var(--text-muted)' }}>{r.sku}</div></td>
                  <td className="py-1.5 text-right whitespace-nowrap">{qty(r.currentStock)} / {qty(r.reorderLevel)}</td>
                  <td className="py-1.5 pl-2 text-right"><Badge s={r.stockStatus} /></td>
                </tr>
              ))}
            </tbody></table>
          )}
        </section>
        <section className="surface-card rounded-xl2 p-4">
          <div className="flex justify-between items-center mb-2"><h3 className="font-display text-sm font-semibold">Expired &amp; expiring (30 days)</h3><Link to="/inventory/expiry-management" className="text-xs text-gold-700 hover:underline">View all</Link></div>
          {!d ? <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Loading…</p> : !d.expiring.length ? <p className="text-xs" style={{ color: 'var(--text-muted)' }}>No batches expired or expiring in 30 days.</p> : (
            <table className="w-full text-xs"><tbody>
              {d.expiring.map((r) => (
                <tr key={r.id} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                  <td className="py-1.5 pr-2"><div className="font-medium">{r.product}</div><div className="font-mono" style={{ color: 'var(--text-muted)' }}>{r.batchNumber}</div></td>
                  <td className="py-1.5 text-right whitespace-nowrap">{formatDate(r.expiryDate)}<div style={{ color: 'var(--text-muted)' }}>{qty(r.quantity)} {r.unit}</div></td>
                  <td className="py-1.5 pl-2 text-right"><Badge s={r.expiryStatus} /></td>
                </tr>
              ))}
            </tbody></table>
          )}
        </section>
        <section className="surface-card rounded-xl2 p-4">
          <div className="flex justify-between items-center mb-2"><h3 className="font-display text-sm font-semibold">Latest stock movements</h3>{d && <span className="text-[11px] inline-flex items-center gap-1" style={{ color: 'var(--text-muted)' }}><RefreshCw size={10} /> {new Date(d.updatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span>}</div>
          {!d ? <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Loading…</p> : (
            <table className="w-full text-xs"><tbody>
              {d.recent.map((r) => (
                <tr key={r._id} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                  <td className="py-1.5 pr-2"><div className="font-medium">{r.product?.name || '-'}</div><div style={{ color: 'var(--text-muted)' }}>{TYPE_LABEL[r.type] || r.type} · {formatDateTime(r.createdAt)}</div></td>
                  <td className={clsx('py-1.5 text-right font-semibold whitespace-nowrap', r.quantity < 0 ? 'text-rose-600' : 'text-emerald-600')}>{r.quantity > 0 ? '+' : ''}{qty(r.quantity)}</td>
                </tr>
              ))}
            </tbody></table>
          )}
        </section>
      </div>
    </div>
  );
}

export function StockOverview() {
  const [tab, setTab] = useState('stock');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState(null);
  const [exporting, setExporting] = useState(null);
  const debounced = useDebounce(search);

  // Movement dates are India days: from 00:00 to 23:59 of the chosen dates.
  const moveParams = useMemo(() => ({
    direction: tab, search: debounced || undefined,
    from: from ? `${from}T00:00:00.000+05:30` : undefined, to: to ? `${to}T23:59:59.999+05:30` : undefined,
  }), [tab, debounced, from, to]);

  const load = useCallback(({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    const req = tab === 'stock'
      ? inventoryService.stockReport({ stockType: 'summary', search: debounced || undefined, page, limit: 20 }).then((r) => ({ data: r.data.data, pagination: r.data.pagination }))
      : inventoryService.ledger({ ...moveParams, page, limit: 20 });
    return req.then((r) => { setRows(r.data); setPagination(r.pagination); }).catch((e) => { if (!silent) toast.error(e.message); }).finally(() => { if (!silent) setLoading(false); });
  }, [tab, debounced, page, moveParams]);
  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load);

  async function download(format) {
    setExporting(format);
    try {
      if (tab === 'stock') await inventoryService.exportStockReport({ stockType: 'summary', search: debounced || undefined }, format);
      else await inventoryService.exportLedger(moveParams, format);
    } catch (err) { toast.error(err.message); } finally { setExporting(null); }
  }

  const stockColumns = [
    { key: 'product', header: 'Product', render: (r) => <div><div className="font-medium">{r.product}</div><div className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>{r.code}</div></div> },
    { key: 'category', header: 'Category' },
    { key: 'purchased', header: 'Purchased', render: (r) => <span className="text-emerald-700">{qty(r.purchased)}</span> },
    { key: 'sold', header: 'Sold', render: (r) => <span className="text-rose-600">{qty(r.sold)}</span> },
    { key: 'returned', header: 'Returned', render: (r) => qty(r.returned) },
    { key: 'damaged', header: 'Damaged', render: (r) => qty(r.damaged) },
    { key: 'currentStock', header: 'Current Stock', render: (r) => <span className="font-semibold">{qty(r.currentStock)} <span className="text-xs font-normal" style={{ color: 'var(--text-muted)' }}>{r.unit}</span></span> },
    { key: 'availableStock', header: 'Available', render: (r) => qty(r.availableStock) },
    { key: 'reorderLevel', header: 'Min. Level', render: (r) => qty(r.reorderLevel) },
    { key: 'value', header: 'Stock Value', render: (r) => formatCurrency(r.value) },
    { key: 'stockStatus', header: 'Status', render: (r) => <Badge s={r.stockStatus} /> },
  ];
  const movementColumns = [
    { key: 'createdAt', header: 'Date', render: (r) => formatDateTime(r.createdAt) },
    { key: 'product', header: 'Item', render: (r) => <div><div className="font-medium">{r.product?.name}</div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>{r.product?.sku}</div></div> },
    { key: 'quantity', header: 'Quantity', render: (r) => <span className={r.quantity > 0 ? 'text-emerald-700 font-medium' : 'text-rose-600 font-medium'}>{qty(Math.abs(r.quantity))} {(r.product?.baseUnit || r.product?.sellingUnit || String(r.product?.unit || '').toLowerCase())}</span> },
    { key: 'type', header: 'Transaction Type', render: (r) => TYPE_LABEL[r.type] || r.type },
    { key: 'referenceNumber', header: 'Reference #', render: (r) => <span className="font-mono text-xs">{r.referenceNumber || '-'}</span> },
    { key: 'user', header: 'By', render: (r) => r.user?.name || '-' },
    { key: 'notes', header: 'Against', render: (r) => <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{r.notes || '-'}</span> },
  ];

  return (
    <div>
      <PageHeader title="Stock Overview" subtitle="Live stock position, products to reorder, expiring batches and stock movements." crumbs={[{ label: 'Inventory' }, { label: 'Stock Overview' }]} />
      <Dashboard />
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex gap-2">
          {TABS.map((t) => (
            <button key={t.key} type="button" onClick={() => { setTab(t.key); setPage(1); setRows([]); }} className={`px-4 py-1.5 rounded-full text-xs font-medium ${tab === t.key ? 'bg-graphite-900 text-white' : 'border'}`} style={tab === t.key ? {} : { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" icon={FileType2} loading={exporting === 'pdf'} disabled={!!exporting || !rows.length} onClick={() => download('pdf')}>PDF</Button>
          <Button variant="gold" icon={FileSpreadsheet} loading={exporting === 'xlsx'} disabled={!!exporting || !rows.length} onClick={() => download('xlsx')}>Excel</Button>
        </div>
      </div>
      <FilterBar>
        <SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={tab === 'stock' ? 'Search product, SKU or barcode...' : 'Search product or reference #...'} className="w-72" />
        {tab !== 'stock' && (
          <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <input type="date" aria-label="From date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} className="rounded-lg border px-2 py-1.5 text-sm" style={inputStyle} />
            to
            <input type="date" aria-label="To date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} className="rounded-lg border px-2 py-1.5 text-sm" style={inputStyle} />
          </span>
        )}
      </FilterBar>
      <DataTable
        loading={loading}
        rows={rows}
        keyField={tab === 'stock' ? 'id' : '_id'}
        emptyTitle={tab === 'stock' ? 'No inventory records found.' : `No ${tab === 'in' ? 'inward' : 'outward'} stock movements for these filters.`}
        pagination={pagination ? { ...pagination, onPageChange: setPage } : null}
        columns={tab === 'stock' ? stockColumns : movementColumns}
        rowClassName={tab === 'stock' ? (r) => (r.tone === 'out' ? 'bg-rose-50/70 dark:bg-rose-950/30' : r.tone === 'low' ? 'bg-amber-50/70 dark:bg-amber-950/30' : '') : undefined}
      />
    </div>
  );
}

export default StockOverview;

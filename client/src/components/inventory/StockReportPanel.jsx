import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import { FileSpreadsheet, FileType2, Printer, RotateCcw, RefreshCw } from 'lucide-react';
import { DataTable, SearchBox, Button } from '../ui/index.js';
import { FilterBar, FilterSelect } from '../ui/FilterBar.jsx';
import { DocumentPreview } from '../DocumentPreview.jsx';
import { inventoryService } from '../../services/index.js';
import { useDebounce } from '../../hooks/useDebounce.js';
import { useLiveRefresh } from '../../hooks/useLiveRefresh.js';
import { formatCurrency, formatNumber, formatDate } from '../../utils/format.js';

// One stock report view (Low Stock, Expiry Management ...) on top of the shared Stock Reports service: tabs for the
// report types, filters, summary cards, a highlighted table and Print / PDF / Excel. It reloads by itself whenever
// stock changes anywhere in the app, so every stock screen shows the same live figures.
const DAY_OPTIONS = [{ value: '7', label: 'Next 7 days' }, { value: '15', label: 'Next 15 days' }, { value: '30', label: 'Next 30 days' }, { value: '60', label: 'Next 60 days' }, { value: '90', label: 'Next 90 days' }, { value: '180', label: 'Next 6 months' }, { value: '365', label: 'Next 1 year' }];
const STATUS_TONE = {
  'Out of Stock': 'bg-rose-100 text-rose-700', 'Low Stock': 'bg-amber-100 text-amber-700', 'In Stock': 'bg-emerald-100 text-emerald-700', Overstock: 'bg-sky-100 text-sky-700',
  Expired: 'bg-rose-100 text-rose-700', Critical: 'bg-rose-100 text-rose-700', Warning: 'bg-amber-100 text-amber-700', OK: 'bg-emerald-100 text-emerald-700',
};
const ROW_TONE = { out: 'bg-rose-50/70 dark:bg-rose-950/30', low: 'bg-amber-50/70 dark:bg-amber-950/30' };
const inputStyle = { borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' };

function formatCell(value, type) {
  if (value === null || value === undefined || value === '') return '-';
  if (type === 'currency') return formatCurrency(value, { decimals: 2 });
  if (type === 'int') return formatNumber(value);
  if (type === 'qty') return Number(value).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  if (type === 'date') return formatDate(value);
  return value;
}

export function StockReportPanel({ types, batch = false, defaultStatus = '' }) {
  const [options, setOptions] = useState(null);
  const [type, setType] = useState(types[0].key);
  const [filters, setFilters] = useState({ category: '', brand: '', status: defaultStatus, days: '30', expFrom: '', expTo: '' });
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(null);
  const [printDoc, setPrintDoc] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const debounced = useDebounce(search);

  useEffect(() => { inventoryService.stockReportOptions().then((r) => setOptions(r.data)).catch(() => {}); }, []);

  const params = useMemo(() => ({
    stockType: type,
    category: filters.category || undefined,
    brand: filters.brand || undefined,
    status: filters.status || undefined,
    search: debounced.trim() || undefined,
    ...(batch ? (filters.expFrom || filters.expTo ? { expFrom: filters.expFrom || undefined, expTo: filters.expTo || undefined } : { days: filters.days }) : {}),
  }), [type, filters, debounced, batch]);

  const load = useCallback(({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    return inventoryService.stockReport({ ...params, page, limit: 25 })
      .then((r) => { setReport(r.data); setUpdatedAt(new Date()); })
      .catch((e) => { if (!silent) { setReport(null); toast.error(e.message); } })
      .finally(() => { if (!silent) setLoading(false); });
  }, [params, page]);
  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load);

  const set = (k) => (v) => { setFilters((f) => ({ ...f, [k]: v })); setPage(1); };
  const dirty = search || filters.category || filters.brand || filters.status !== defaultStatus || filters.days !== '30' || filters.expFrom || filters.expTo;
  const reset = () => { setFilters({ category: '', brand: '', status: defaultStatus, days: '30', expFrom: '', expTo: '' }); setSearch(''); setPage(1); };
  const total = report?.pagination?.total || 0;
  const current = types.find((t) => t.key === type);

  async function download(format) {
    setExporting(format);
    try { await inventoryService.exportStockReport(params, format); } catch (err) { toast.error(err.message); } finally { setExporting(null); }
  }

  const columns = (report?.columns || []).filter((c) => !['brand'].includes(c.key) || !batch).map((c) => ({
    key: c.key,
    header: c.label,
    render: (r) => {
      if (c.key === 'product') return <span className="font-medium">{r.product}</span>;
      if (c.key === 'sku' || c.key === 'batchNumber') return <span className="font-mono text-xs">{r[c.key]}</span>;
      if (c.key === 'stockStatus' || c.key === 'expiryStatus') return <span className={clsx('text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap', STATUS_TONE[r[c.key]])}>{r[c.key]}</span>;
      if (c.key === 'daysLeft') return <span className={r.daysLeft < 0 ? 'text-rose-600 font-semibold' : r.daysLeft <= 7 ? 'text-rose-600 font-semibold' : r.daysLeft <= 30 ? 'text-amber-600 font-semibold' : ''}>{r.daysLeft < 0 ? `${formatNumber(-r.daysLeft)} days ago` : `${formatNumber(r.daysLeft)} days`}</span>;
      if (c.key === 'currentStock') return <span className={clsx('font-semibold', r.currentStock <= 0 ? 'text-rose-600' : r.tone === 'low' ? 'text-amber-600' : '')}>{formatCell(r.currentStock, c.type)}</span>;
      return formatCell(r[c.key], c.type);
    },
  }));

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex flex-wrap gap-2">
          {types.map((t) => (
            <button key={t.key} type="button" onClick={() => { setType(t.key); setPage(1); }}
              className={clsx('px-4 py-1.5 rounded-full text-xs font-medium', type === t.key ? 'bg-graphite-900 text-white' : 'border')}
              style={type === t.key ? undefined : { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={Printer} disabled={loading || !total} onClick={() => setPrintDoc({ url: '/inventory/report/export', params, title: report?.title || current.label })}>Print</Button>
          <Button variant="outline" icon={FileType2} loading={exporting === 'pdf'} disabled={!!exporting || loading || !total} onClick={() => download('pdf')}>PDF</Button>
          <Button variant="gold" icon={FileSpreadsheet} loading={exporting === 'xlsx'} disabled={!!exporting || loading || !total} onClick={() => download('xlsx')}>Excel</Button>
        </div>
      </div>

      <FilterBar>
        {batch && !(filters.expFrom || filters.expTo) && type !== 'expired' && <FilterSelect label="Expiring within" value={filters.days} onChange={set('days')} options={DAY_OPTIONS} />}
        {batch && (
          <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            Expiry date
            <input type="date" aria-label="Expiry from" value={filters.expFrom} max={filters.expTo || undefined} onChange={(e) => set('expFrom')(e.target.value)} className="rounded-lg border px-2 py-1.5 text-sm" style={inputStyle} />
            to
            <input type="date" aria-label="Expiry to" value={filters.expTo} min={filters.expFrom || undefined} onChange={(e) => set('expTo')(e.target.value)} className="rounded-lg border px-2 py-1.5 text-sm" style={inputStyle} />
          </span>
        )}
        <FilterSelect value={filters.category} onChange={set('category')} placeholder="All Categories" options={(options?.categories || []).filter((c) => !c.parent).map((c) => ({ value: c._id, label: c.name }))} />
        <FilterSelect value={filters.brand} onChange={set('brand')} placeholder="All Brands" options={(options?.brands || []).map((b) => ({ value: b._id, label: b.name }))} />
        <FilterSelect value={filters.status} onChange={set('status')} placeholder="Any Product Status" options={(options?.productStatuses || []).map((s) => ({ value: s, label: s.charAt(0).toUpperCase() + s.slice(1) }))} />
        <SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Search product, SKU or barcode..." className="w-64" />
        {dirty && <Button variant="ghost" size="sm" icon={RotateCcw} onClick={reset}>Reset</Button>}
      </FilterBar>

      <div className="flex items-center justify-between gap-2 mb-3 text-xs" style={{ color: 'var(--text-muted)' }}>
        <span>{current.description || report?.filtersText}</span>
        {updatedAt && <span className="inline-flex items-center gap-1 whitespace-nowrap"><RefreshCw size={11} /> Live - updated {updatedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>}
      </div>

      <div className={clsx('grid grid-cols-2 gap-3 mb-4', (report?.summary?.length || 5) > 5 ? 'lg:grid-cols-6' : 'lg:grid-cols-5')}>
        {(report?.summary || [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }, { key: 'e' }]).map((s) => (
          <div key={s.key} className="surface-card rounded-xl2 px-4 py-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ color: 'var(--text-muted)' }}>{s.label || ' '}</div>
            <div className={clsx('mt-1 text-xl font-semibold tabular-nums', ['out', 'expired', 'critical'].includes(s.key) && s.value > 0 ? 'text-rose-600' : s.key === 'low' && s.value > 0 ? 'text-amber-600' : '')} style={{ color: ['out', 'expired', 'critical', 'low'].includes(s.key) && s.value > 0 ? undefined : 'var(--text-primary)' }}>
              {s.label ? formatCell(s.value, s.type) : ' '}
            </div>
          </div>
        ))}
      </div>

      <DataTable
        loading={loading}
        rows={report?.data || []}
        keyField="id"
        columns={columns.length ? columns : [{ key: 'product', header: 'Product' }]}
        emptyTitle={batch ? 'No batches match these filters.' : 'No products need reordering.'}
        emptyDescription={batch ? 'Change the window or clear a filter.' : 'Every product is above its minimum stock level.'}
        pagination={report?.pagination ? { ...report.pagination, onPageChange: setPage } : null}
        rowClassName={(r) => ROW_TONE[r.tone] || ''}
      />
      {report?.note && <p className="text-xs mt-3" style={{ color: 'var(--text-muted)' }}>{report.note}</p>}
      <DocumentPreview doc={printDoc} onClose={() => setPrintDoc(null)} />
    </div>
  );
}

export default StockReportPanel;

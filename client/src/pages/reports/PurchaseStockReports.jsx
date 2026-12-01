import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Printer, FileDown, FileSpreadsheet } from 'lucide-react';
import { PageHeader, DataTable, Button, SearchBox, Input } from '../../components/ui/index.js';
import { DocumentPreview } from '../../components/DocumentPreview.jsx';
import { purchaseReportService, purchaseAnalysisService } from '../../services/index.js';
import { formatCurrency, formatDate, formatDateTime } from '../../utils/format.js';

// Purchase & Stock reports: one screen, one tab per report. Filters: search, dates, supplier, item.
// Print shows the PDF the server makes (identical to the download); Excel downloads the same table.
const REPORTS = [
  ['orders', 'Purchase Orders'], ['invoices', 'Purchase Invoices'], ['returns', 'Purchase Returns'], ['inward', 'Purchase Inward'],
  ['stock', 'Current Stock'], ['ledger', 'Item Stock Ledger'], ['supplier', 'Supplier-wise'], ['extra', 'Extra Purchases'],
];
const PAGE_SIZE = 50;
const fmt = (v, type) => {
  if (v === null || v === undefined || v === '') return '';
  if (type === 'currency') return formatCurrency(v);
  if (type === 'date') return formatDate(v);
  if (type === 'datetime') return formatDateTime(v);
  if (type === 'number') return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  return String(v);
};
const saveBlob = (blob, name) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export function PurchaseStockReports() {
  const [type, setType] = useState('invoices');
  const [filters, setFilters] = useState({ search: '', from: '', to: '', vendor: '', product: '' });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [opts, setOpts] = useState({ vendors: [], products: [] });
  const [doc, setDoc] = useState(null);
  const [page, setPage] = useState(1);
  useEffect(() => { purchaseAnalysisService.options().then((r) => setOpts(r.data)).catch(() => {}); }, []);

  const params = useMemo(() => Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), [filters]);
  useEffect(() => {
    setLoading(true);
    const t = setTimeout(() => {
      purchaseReportService.get(type, params).then((r) => setData(r.data)).catch((err) => toast.error(err.message)).finally(() => setLoading(false));
    }, filters.search ? 300 : 0);
    return () => clearTimeout(t);
  }, [type, params]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setPage(1), [type, params]);
  const allRows = data?.rows || [];
  const totalPages = Math.max(1, Math.ceil(allRows.length / PAGE_SIZE));

  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e?.target ? e.target.value : e }));
  const title = REPORTS.find((r) => r[0] === type)[1];
  async function excel() {
    try { saveBlob(await purchaseReportService.download(type, params, 'xlsx'), `${title.toLowerCase().replace(/\s+/g, '-')}.xlsx`); } catch (err) { toast.error(err.message); }
  }
  const selectCls = 'w-full h-10 rounded-lg border px-3 text-sm bg-[var(--bg-surface)]';
  const selectStyle = { borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' };

  return (
    <div>
      <PageHeader title="Purchase & Stock Reports" crumbs={[{ label: 'Reports' }, { label: 'Purchase & Stock' }]}
        actions={(
          <>
            <Button variant="outline" icon={FileSpreadsheet} onClick={excel}>Excel</Button>
            <Button variant="outline" icon={FileDown} onClick={() => setDoc({ url: `/purchase-reports/${type}`, params, title })}>Download PDF</Button>
            <Button icon={Printer} onClick={() => setDoc({ url: `/purchase-reports/${type}`, params, title })}>Print</Button>
          </>
        )} />

      <div className="flex gap-1 mb-4 overflow-x-auto border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        {REPORTS.map(([k, label]) => (
          <button key={k} type="button" onClick={() => setType(k)}
            className={`px-3.5 h-10 text-sm font-medium border-b-2 -mb-px whitespace-nowrap ${type === k ? 'border-gold-600 text-gold-700' : 'border-transparent'}`}
            style={type === k ? {} : { color: 'var(--text-secondary)' }}>{label}</button>
        ))}
      </div>

      <div className="surface-card rounded-xl p-4 mb-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <div className="lg:col-span-1"><SearchBox value={filters.search} onChange={set('search')} placeholder="Search number / item..." /></div>
        <Input label="From" type="date" value={filters.from} onChange={set('from')} />
        <Input label="To" type="date" value={filters.to} onChange={set('to')} />
        <label className="block">
          <span className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>Supplier</span>
          <select value={filters.vendor} onChange={set('vendor')} className={selectCls} style={selectStyle}>
            <option value="">All suppliers</option>
            {opts.vendors.map((v) => <option key={v._id} value={v._id}>{v.name}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>Item{type === 'ledger' ? ' (required)' : ''}</span>
          <select value={filters.product} onChange={set('product')} className={selectCls} style={selectStyle}>
            <option value="">{type === 'ledger' ? 'Select an item' : 'All items'}</option>
            {opts.products.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
          </select>
        </label>
      </div>

      {data?.summary?.length > 0 && (
        <div className="flex flex-wrap gap-3 mb-3">
          {data.summary.map((s) => (
            <div key={s.label} className="surface-card rounded-lg px-4 py-2.5">
              <div className="text-[11px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>{s.label}</div>
              <div className="text-base font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>{fmt(s.value, s.type) || '0'}</div>
            </div>
          ))}
        </div>
      )}
      {data?.formula && <p className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>{data.formula}</p>}

      <DataTable loading={loading} rows={allRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((r, i) => ({ _key: i, ...r }))} keyField="_key"
        pagination={allRows.length > PAGE_SIZE ? { page, totalPages, total: allRows.length, limit: PAGE_SIZE, onPageChange: setPage } : null}
        emptyTitle={type === 'ledger' && !filters.product ? 'Select an item to see its stock ledger.' : 'No records for these filters.'}
        columns={(data?.columns || []).map((c) => ({
          key: c.key, header: c.label,
          render: (r) => <span className={r.emphasis ? 'font-semibold' : ''}>{fmt(r[c.key], c.type)}</span>,
        }))} />

      <DocumentPreview doc={doc} onClose={() => setDoc(null)} />
    </div>
  );
}

export default PurchaseStockReports;

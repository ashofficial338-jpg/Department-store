import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import { FileSpreadsheet, Upload, Download, CheckCircle2, AlertTriangle, ArrowLeft, History, FileWarning } from 'lucide-react';
import { Button, Modal, DataTable } from '../ui/index.js';
import { stockUploadService } from '../../services/index.js';
import { formatDateTime, formatNumber } from '../../utils/format.js';

// Bulk stock upload from Excel: download template -> upload -> preview (errors per row) -> confirm -> result.
// Only valid rows are imported; the same file can never be imported twice; failed rows download as an error report.
const qty = (v) => (v || v === 0 ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '-');

function Stat({ label, value, tone }) {
  const tones = { good: 'text-emerald-600', bad: 'text-rose-600', accent: 'text-gold-700' };
  return (
    <div className="rounded-lg border px-3 py-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
      <div className="text-[11px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>{label}</div>
      <div className={clsx('text-lg font-semibold mt-0.5', tones[tone])}>{value}</div>
    </div>
  );
}

function UploadHistory() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState(null);
  useEffect(() => {
    setLoading(true);
    stockUploadService.history({ page, limit: 10 }).then((r) => { setRows(r.data); setPagination(r.pagination); }).catch((e) => toast.error(e.message)).finally(() => setLoading(false));
  }, [page]);
  return (
    <DataTable
      loading={loading} rows={rows} emptyTitle="No stock uploads yet." pagination={pagination ? { ...pagination, onPageChange: setPage } : null}
      columns={[
        { key: 'importNumber', header: 'Import #', render: (r) => <span className="font-mono text-xs">{r.importNumber}</span> },
        { key: 'fileName', header: 'File', render: (r) => <span className="text-xs">{r.fileName}</span> },
        { key: 'importedAt', header: 'Imported', render: (r) => <span className="text-xs">{formatDateTime(r.importedAt)}<br />{r.uploadedBy?.name || ''}</span> },
        { key: 'totalRecords', header: 'Rows', render: (r) => formatNumber(r.totalRecords) },
        { key: 'imported', header: 'Imported', render: (r) => <span className="text-emerald-600">{formatNumber(r.imported)}</span> },
        { key: 'failed', header: 'Failed', render: (r) => (r.failed ? <span className="text-rose-600">{formatNumber(r.failed)}</span> : '-') },
        { key: 'qty', header: 'Qty added', render: (r) => qty(r.stats?.postedQuantity) },
        { key: 'err', header: '', render: (r) => (r.failed ? <Button size="sm" variant="outline" icon={FileWarning} onClick={() => stockUploadService.errorReport(r._id).catch((e) => toast.error(e.message))}>Errors</Button> : null) },
      ]}
    />
  );
}

export function StockUpload({ onImported }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('upload');
  const [step, setStep] = useState('pick'); // pick | preview | confirm | done
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [onlyInvalid, setOnlyInvalid] = useState(false);
  const input = useRef(null);

  function reset() { setStep('pick'); setFile(null); setPreview(null); setResult(null); setOnlyInvalid(false); if (input.current) input.current.value = ''; }
  async function close() {
    if (preview?.importId && step !== 'done') stockUploadService.cancel(preview.importId).catch(() => {});
    setOpen(false); reset(); setTab('upload');
  }

  async function check() {
    if (!file) { toast.error('Choose the filled Excel file first.'); return; }
    setBusy(true);
    try {
      const res = await stockUploadService.upload(file);
      setPreview(res.data); setStep('preview');
      setOnlyInvalid(res.data.summary.invalid > 0);
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }
  async function uploadAgain() {
    if (preview?.importId) stockUploadService.cancel(preview.importId).catch(() => {});
    reset();
  }
  async function confirm() {
    setBusy(true);
    try {
      const res = await stockUploadService.confirm(preview.importId);
      setResult(res.data); setStep('done');
      toast.success(`Stock imported: ${res.data.imported} row(s).`);
      onImported?.();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  const s = preview?.summary;
  const shown = useMemo(() => (preview ? preview.rows.filter((r) => !onlyInvalid || r.status === 'invalid') : []), [preview, onlyInvalid]);

  return (
    <>
      <Button variant="outline" icon={FileSpreadsheet} onClick={() => setOpen(true)}>Excel Stock Upload</Button>
      <Modal open={open} onClose={close} title="Excel Stock Upload" size="xl">
        <div className="flex gap-1 mb-4 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          {[['upload', 'Upload', Upload], ['history', 'Import History', History]].map(([k, label, Icon]) => (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={clsx('inline-flex items-center gap-1.5 px-3 py-2 text-sm -mb-px border-b-2', tab === k ? 'border-gold-600 text-gold-700 font-medium' : 'border-transparent')}
              style={tab === k ? undefined : { color: 'var(--text-secondary)' }}>
              <Icon size={14} />{label}
            </button>
          ))}
        </div>

        {tab === 'history' && <UploadHistory />}

        {tab === 'upload' && step === 'pick' && (
          <div className="space-y-5">
            <div className="rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center gap-3 justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
              <div>
                <div className="font-medium text-sm">1. Download the template</div>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>Columns: Product Name, SKU, Barcode, Category, Opening Stock, Stock Addition, Purchase Price, Supplier, Entry Date, Remarks. Includes dropdowns, an example sheet and instructions.</p>
              </div>
              <Button variant="outline" icon={Download} onClick={() => stockUploadService.template().catch((e) => toast.error(e.message))}>Download Template</Button>
            </div>
            <div className="rounded-xl border p-4 space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="font-medium text-sm">2. Upload the filled file (.xlsx or .xls)</div>
              <input ref={input} type="file" accept=".xlsx,.xls" onChange={(e) => setFile(e.target.files?.[0] || null)} className="block text-sm" />
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Every row is checked first - nothing is saved until you confirm.</p>
              <Button icon={Upload} onClick={check} loading={busy} disabled={!file}>Upload &amp; Check</Button>
            </div>
          </div>
        )}

        {tab === 'upload' && step === 'preview' && preview && (
          <div className="space-y-4">
            {preview.alreadyImported && <div className="rounded-lg px-3 py-2 text-sm bg-rose-50 text-rose-700 flex items-center gap-2"><AlertTriangle size={15} />{preview.alreadyImported}</div>}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              <Stat label="Rows" value={formatNumber(s.total)} />
              <Stat label="Valid" value={formatNumber(s.valid)} tone="good" />
              <Stat label="Invalid" value={formatNumber(s.invalid)} tone={s.invalid ? 'bad' : undefined} />
              <Stat label="New products" value={formatNumber(s.newProducts)} />
              <Stat label="Existing products" value={formatNumber(s.existingProducts)} />
              <Stat label="Total qty to add" value={qty(s.totalQuantity)} tone="accent" />
            </div>
            <div className="flex flex-wrap items-center gap-2 justify-between">
              <label className="text-sm inline-flex items-center gap-2"><input type="checkbox" checked={onlyInvalid} onChange={(e) => setOnlyInvalid(e.target.checked)} /> Show invalid rows only</label>
              <div className="flex gap-2">
                {s.invalid > 0 && <Button size="sm" variant="outline" icon={FileWarning} onClick={() => stockUploadService.errorReport(preview.importId).catch((e) => toast.error(e.message))}>Download Error Report</Button>}
                <Button size="sm" variant="outline" icon={ArrowLeft} onClick={uploadAgain}>Upload Corrected File</Button>
              </div>
            </div>
            <div className="max-h-[46vh] overflow-auto rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
              <table className="w-full text-xs">
                <thead className="sticky top-0" style={{ background: 'var(--bg-surface)' }}>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    {['Row', 'Product', 'SKU / Barcode', 'Opening', 'Addition', 'Price', 'Date', 'Status / Errors'].map((h) => <th key={h} className="text-left px-2 py-2 font-medium">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.rowNumber} className={r.status === 'invalid' ? 'bg-rose-50/70 dark:bg-rose-950/30' : ''} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                      <td className="px-2 py-1.5 font-mono">{r.rowNumber}</td>
                      <td className="px-2 py-1.5">
                        <div className="font-medium">{r.product?.name || r.values.name || '-'}</div>
                        {r.action === 'new' && <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700">New product</span>}
                        {r.action === 'existing' && <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Existing {r.product?.sku}</span>}
                      </td>
                      <td className="px-2 py-1.5">{[r.values.sku, r.values.barcode].filter(Boolean).join(' / ') || '-'}</td>
                      <td className="px-2 py-1.5 text-right">{r.opening ? qty(r.opening) : '-'}</td>
                      <td className="px-2 py-1.5 text-right">{r.addition ? qty(r.addition) : '-'}</td>
                      <td className="px-2 py-1.5 text-right">{r.values.price || '-'}</td>
                      <td className="px-2 py-1.5">{r.values.date || 'Today'}</td>
                      <td className="px-2 py-1.5">
                        {r.status === 'valid'
                          ? <span className="inline-flex items-center gap-1 text-emerald-600"><CheckCircle2 size={13} />Valid</span>
                          : <span className="inline-flex items-start gap-1 text-rose-600"><AlertTriangle size={13} className="mt-px shrink-0" />{r.errors.join(' ')}</span>}
                        {r.warnings.length > 0 && <div className="text-amber-600 mt-0.5">{r.warnings.join(' ')}</div>}
                      </td>
                    </tr>
                  ))}
                  {!shown.length && <tr><td colSpan={8} className="px-2 py-6 text-center" style={{ color: 'var(--text-muted)' }}>No rows to show.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={close}>Cancel</Button>
              <Button onClick={() => setStep('confirm')} disabled={!s.valid || !!preview.alreadyImported}>Continue ({formatNumber(s.valid)} valid)</Button>
            </div>
          </div>
        )}

        {tab === 'upload' && step === 'confirm' && preview && (
          <div className="space-y-4 max-w-lg mx-auto">
            <h3 className="font-display text-base font-semibold">Confirm stock import</h3>
            <div className="rounded-xl border divide-y text-sm" style={{ borderColor: 'var(--border-subtle)' }}>
              {[
                ['Total products detected', formatNumber(s.productsDetected)],
                ['Valid records (will be imported)', formatNumber(s.valid)],
                ['Invalid records (skipped)', formatNumber(s.invalid)],
                ['New products (will be created)', formatNumber(s.newProducts)],
                ['Existing products', formatNumber(s.existingProducts)],
                ['Opening stock to add', qty(s.openingQuantity)],
                ['Stock addition to add', qty(s.additionQuantity)],
              ].map(([l, v]) => <div key={l} className="flex justify-between px-4 py-2.5" style={{ borderColor: 'var(--border-subtle)' }}><span style={{ color: 'var(--text-secondary)' }}>{l}</span><span className="font-medium">{v}</span></div>)}
              <div className="flex justify-between px-4 py-3 bg-gold-50 font-semibold" style={{ borderColor: 'var(--border-subtle)' }}><span>Total stock quantity to be added</span><span className="text-gold-700">{qty(s.totalQuantity)}</span></div>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Each valid row adds stock once (Opening Stock and / or Stock Addition) and appears in the stock ledger and Stock Reports. This file cannot be imported again.</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" icon={ArrowLeft} onClick={() => setStep('preview')}>Back</Button>
              <Button onClick={confirm} loading={busy}>Confirm Import</Button>
            </div>
          </div>
        )}

        {tab === 'upload' && step === 'done' && result && (
          <div className="space-y-4 max-w-lg mx-auto text-center">
            <CheckCircle2 size={40} className="mx-auto text-emerald-600" />
            <h3 className="font-display text-base font-semibold">Import {result.importNumber} finished</h3>
            <div className="grid grid-cols-2 gap-2 text-left">
              <Stat label="Rows imported" value={formatNumber(result.imported)} tone="good" />
              <Stat label="Rows failed / skipped" value={formatNumber(result.failed)} tone={result.failed ? 'bad' : undefined} />
              <Stat label="Products created" value={formatNumber(result.stats?.createdProducts || 0)} />
              <Stat label="Quantity added" value={qty(result.stats?.postedQuantity)} tone="accent" />
            </div>
            <div className="flex justify-center gap-2">
              {result.failed > 0 && <Button variant="outline" icon={FileWarning} onClick={() => stockUploadService.errorReport(result._id).catch((e) => toast.error(e.message))}>Download Error Report</Button>}
              <Button variant="outline" onClick={reset}>Upload Another File</Button>
              <Button onClick={close}>Done</Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}

export default StockUpload;

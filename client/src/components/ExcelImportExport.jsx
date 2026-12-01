import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Download, Upload, CheckCircle2, X, FileSpreadsheet, AlertTriangle, Trash2, Save } from 'lucide-react';
import { Button, Modal, DataTable, Input } from './ui/index.js';
import { excelImportService, productService } from '../services/index.js';
import { formatCurrency, formatDateTime } from '../utils/format.js';

// Excel Import / Export for one section: kind = 'purchase' | 'sale' | 'stock'.
// Download the template, fill ANY columns (nothing is mandatory), upload, check / edit the preview, Confirm.
// Complete rows become real purchases / bills / stock entries; the rest wait on the "Incomplete" tab.
const TITLES = { purchase: 'Purchase', sale: 'Sale', stock: 'Stock Entry' };
const SAVED_AS = { purchase: 'saved as purchases', sale: 'billed', stock: 'stock updated' };
const READY = { purchase: 'Will be saved as a purchase', sale: 'Will be billed', stock: 'Will update stock' };
const cellCls = 'w-full rounded border px-1.5 py-1 text-xs bg-[var(--bg-surface)]';
const cellStyle = { borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' };
const saveBlob = (blob, name) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const toRows = (list) => list.map(({ rowNumber, values, choice }) => ({ rowNumber, values, choice }));

function ItemChoice({ kind, row, products, onChange }) {
  const auto = row.item ? `✓ ${row.item.name}${row.item.by === 'code' ? ' (code)' : row.item.by === 'name' ? ' (name)' : ''}`
    : row.action === 'create' ? `+ New item: ${row.values.itemName}` : '— no item —';
  const value = row.choice && !['auto', 'none'].includes(row.choice) ? row.choice : row.choice === 'none' ? 'none' : 'auto';
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`${cellCls} min-w-[11rem]`} style={cellStyle} aria-label={`Row ${row.rowNumber} item`}>
      <option value="auto">{auto}</option>
      {kind !== 'sale' && <option value="none">Do not link</option>}
      <optgroup label="Choose an item">
        {products.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
      </optgroup>
    </select>
  );
}

// Editable rows table, shared by the upload preview and the Incomplete tab.
function RowsTable({ kind, fields, rows, products, onEdit, extra }) {
  return (
    <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border-subtle)' }}>
      <table className="text-sm w-full" style={{ minWidth: `${fields.length * 120 + 520}px` }}>
        <thead>
          <tr className="text-left text-[11px] uppercase" style={{ background: 'var(--bg-surface-muted)', color: 'var(--text-muted)' }}>
            <th className="px-2 py-2 w-12">Row</th>
            {fields.map((f) => <th key={f.key} className="px-1.5 py-2">{f.label}</th>)}
            <th className="px-2 py-2 w-48">Item</th>
            <th className="px-2 py-2 w-60">Result</th>
            {extra && <th className="w-24" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r._id || r.rowNumber} className="align-top" style={{ borderTop: '1px solid var(--border-subtle)' }}>
              <td className="px-2 py-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>{r.rowNumber}</td>
              {fields.map((f) => (
                <td key={f.key} className="px-1 py-1">
                  <input value={r.values?.[f.key] ?? ''} onChange={(e) => onEdit(r, { values: { [f.key]: e.target.value } })}
                    className={cellCls} style={cellStyle} aria-label={`Row ${r.rowNumber} ${f.label}`} />
                </td>
              ))}
              <td className="px-1 py-1"><ItemChoice kind={kind} row={r} products={products} onChange={(choice) => onEdit(r, { choice })} /></td>
              <td className="px-2 py-1.5 text-xs">
                {r.ready
                  ? <span className="text-emerald-700 font-medium">{READY[kind]}</span>
                  : <span className="text-amber-700">Kept as incomplete{r.reason ? ` - ${r.reason}` : ''}</span>}
                {(r.warnings || r.notes || []).filter((w) => w !== r.reason).map((w) => <div key={w} className="text-rose-600 mt-0.5 flex gap-1"><AlertTriangle size={11} className="shrink-0 mt-0.5" />{w}</div>)}
              </td>
              {extra && <td className="px-1 py-1">{extra(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Re-checks edited rows on the server shortly after typing stops. Uses the newest rows (a ref) and ignores an
// answer for a row that was edited again meanwhile.
function useRowChecker(kind, rows, setRows, keyOf) {
  const [checking, setChecking] = useState(false);
  const latest = useRef(rows);
  latest.current = rows;
  const dirty = useRef(new Set());
  const versions = useRef(new Map());
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  function edit(row, patch) {
    const k = keyOf(row);
    setRows((list) => list.map((r) => (keyOf(r) === k ? { ...r, ...patch, values: { ...r.values, ...(patch.values || {}) } } : r)));
    versions.current.set(k, (versions.current.get(k) || 0) + 1);
    dirty.current.add(k);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const keys = [...dirty.current];
      dirty.current.clear();
      const current = latest.current.filter((r) => keys.includes(keyOf(r)));
      if (!current.length) return;
      const sent = new Map(current.map((r) => [keyOf(r), versions.current.get(keyOf(r)) || 0]));
      setChecking(true);
      try {
        const res = await excelImportService.check(kind, current.map((r) => ({ rowNumber: r.rowNumber, values: r.values, choice: r.choice })));
        setRows((list) => list.map((r) => {
          const i = current.findIndex((c) => keyOf(c) === keyOf(r));
          const fresh = i >= 0 ? res.data[i] : null;
          return fresh && (versions.current.get(keyOf(r)) || 0) === sent.get(keyOf(r)) ? { ...r, ...fresh, _id: r._id } : r;
        }));
      } catch (err) { toast.error(err.message); } finally { setChecking(false); }
    }, 600);
  }
  return { edit, checking };
}

function ImportTab({ kind, fields, products, onImported }) {
  const [preview, setPreview] = useState(null); // { importId, fileName, alreadyImported }
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const { edit, checking } = useRowChecker(kind, rows, setRows, (r) => r.rowNumber);

  async function template() {
    try { saveBlob(await excelImportService.template(kind), `${kind}-template.xlsx`); } catch (err) { toast.error(err.message); }
  }
  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/\.(xlsx|xls)$/i.test(file.name)) { toast.error('Choose an Excel file (.xlsx or .xls).'); return; }
    setBusy(true);
    try {
      const res = await excelImportService.upload(kind, file);
      if (!res.data.rows.length) toast('The file has no filled rows.', { icon: 'ℹ️' });
      setPreview({ importId: res.data.importId, fileName: res.data.fileName, alreadyImported: res.data.alreadyImported });
      setRows(res.data.rows);
    } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  }
  async function confirm() {
    setBusy(true);
    try {
      const res = await excelImportService.confirm(preview.importId, toRows(rows));
      const d = res.data;
      toast.success(`${d.totalRecords} row(s): ${d.imported} ${SAVED_AS[kind]}${d.incomplete ? `, ${d.incomplete} kept as incomplete` : ''}${d.failed ? `, ${d.failed} failed` : ''}.`, { duration: 6000 });
      setPreview(null); setRows([]);
      onImported(d);
    } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  }
  async function cancel() {
    try { await excelImportService.cancelPreview(preview.importId); } catch { /* already gone */ }
    setPreview(null); setRows([]);
  }
  const summary = useMemo(() => ({ ready: rows.filter((r) => r.ready).length, value: rows.filter((r) => r.ready).reduce((t, r) => t + (Number(r.value) || 0), 0) }), [rows]);

  if (!preview) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" icon={Download} onClick={template}>Download {TITLES[kind]} Template</Button>
          <Button icon={Upload} onClick={() => fileRef.current?.click()} loading={busy}>Upload Excel</Button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={onFile} />
        </div>
        <ol className="text-sm space-y-1 list-decimal pl-5" style={{ color: 'var(--text-secondary)' }}>
          <li>Download the template and fill <strong>any</strong> columns - none is mandatory.</li>
          <li>Upload it (.xlsx or .xls), check the preview, change anything you need.</li>
          <li>Confirm. {kind === 'purchase' ? 'Rows with supplier + item + quantity are saved as purchases.' : kind === 'sale' ? 'Rows with item + quantity are billed (rows with the same Bill No. = one bill).' : 'Rows with item + quantity update the stock.'} Other rows wait on the Incomplete tab.</li>
        </ol>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm min-w-0">
          <FileSpreadsheet size={18} className="text-emerald-600 shrink-0" />
          <span className="font-medium truncate">{preview.fileName}</span>
          {checking && <span className="text-xs" style={{ color: 'var(--text-muted)' }}>checking…</span>}
        </div>
        <div className="flex flex-wrap gap-4 text-sm tabular-nums">
          <span>Rows <strong>{rows.length}</strong></span>
          <span className="text-emerald-700">Ready <strong>{summary.ready}</strong></span>
          <span className="text-amber-700">Incomplete <strong>{rows.length - summary.ready}</strong></span>
          {summary.value > 0 && <span>Value <strong>{formatCurrency(summary.value)}</strong></span>}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" icon={X} onClick={cancel} disabled={busy}>Cancel</Button>
          <Button icon={CheckCircle2} onClick={confirm} loading={busy} disabled={!rows.length || checking}>Confirm Import</Button>
        </div>
      </div>
      {preview.alreadyImported && <div className="text-sm rounded-lg px-3 py-2 bg-amber-50 text-amber-800">{preview.alreadyImported}</div>}
      <RowsTable kind={kind} fields={fields} rows={rows} products={products} onEdit={edit} />
      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Blank cells are fine. Warnings appear only for values that could not be read; those values are left blank.</p>
    </div>
  );
}

function IncompleteTab({ kind, fields, products, onChanged }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(null);
  const { edit, checking } = useRowChecker(kind, rows, setRows, (r) => r._id);
  function load() {
    setLoading(true);
    excelImportService.records(kind, { limit: 100 }).then((r) => setRows(r.data.map((x) => ({ ...x, ready: false, reason: (x.notes || []).at(-1) })))).catch((err) => toast.error(err.message)).finally(() => setLoading(false));
  }
  useEffect(load, [kind]);
  async function save(r) {
    setSaving(r._id);
    try {
      const res = await excelImportService.updateRecord(r._id, { values: r.values, choice: r.choice || 'auto' });
      toast[res.data.status === 'done' ? 'success' : 'error'](res.message);
      load(); onChanged();
    } catch (err) { toast.error(err.message); } finally { setSaving(null); }
  }
  async function discard(r) {
    if (!window.confirm('Discard this row? It never changed stock or balances.')) return;
    try { await excelImportService.discardRecord(r._id); load(); onChanged(); } catch (err) { toast.error(err.message); }
  }
  if (loading) return <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Loading…</p>;
  if (!rows.length) return <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Nothing waiting - every imported row is complete.</p>;
  return (
    <div className="space-y-2">
      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Fill in what is missing and press Save - the row is saved for real as soon as it is complete.{checking ? ' Checking…' : ''}</p>
      <RowsTable kind={kind} fields={fields} rows={rows} products={products} onEdit={edit}
        extra={(r) => (
          <div className="flex gap-1">
            <button type="button" title="Save" onClick={() => save(r)} disabled={saving === r._id} className="p-1.5 rounded hover:bg-gold-50"><Save size={15} /></button>
            <button type="button" title="Discard" onClick={() => discard(r)} className="p-1.5 rounded hover:bg-rose-50 text-rose-600"><Trash2 size={15} /></button>
          </div>
        )} />
    </div>
  );
}

function HistoryTab({ kind, refreshKey }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState(null);
  useEffect(() => {
    setLoading(true);
    excelImportService.imports(kind, { page, limit: 10 }).then((r) => { setRows(r.data); setPagination(r.pagination); })
      .catch((err) => toast.error(err.message)).finally(() => setLoading(false));
  }, [kind, page, refreshKey]);
  return (
    <DataTable loading={loading} rows={rows} emptyTitle="No files imported yet." pagination={pagination ? { ...pagination, onPageChange: setPage } : null}
      columns={[
        { key: 'when', header: 'Uploaded', render: (r) => formatDateTime(r.importedAt || r.createdAt) },
        { key: 'file', header: 'File', render: (r) => <span className="truncate max-w-[200px] inline-block align-bottom">{r.fileName}</span> },
        { key: 'total', header: 'Rows', render: (r) => r.totalRecords },
        { key: 'ok', header: 'Saved', render: (r) => <span className="text-emerald-700">{r.imported}</span> },
        { key: 'inc', header: 'Incomplete', render: (r) => <span className={r.incomplete ? 'text-amber-700' : ''}>{r.incomplete}</span> },
        { key: 'fail', header: 'Failed', render: (r) => <span className={r.failed ? 'text-rose-600' : ''}>{r.failed}</span> },
        ...(kind !== 'stock' ? [{ key: 'value', header: 'Value', render: (r) => formatCurrency(r.totalValue || 0) }] : []),
        { key: 'by', header: 'By', render: (r) => r.uploadedBy?.name || '-' },
        { key: 'file2', header: '', render: (r) => <Button size="sm" variant="outline" icon={Download} onClick={async () => { try { saveBlob(await excelImportService.originalFile(r._id), r.fileName); } catch (err) { toast.error(err.message); } }}>Original</Button> },
      ]} />
  );
}

function ExportBox({ kind }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      saveBlob(await excelImportService.export(kind, { ...(from ? { from } : {}), ...(to ? { to } : {}) }), `${kind}-export-${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-3">
      <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
        Download your {kind === 'purchase' ? 'purchases' : kind === 'sale' ? 'bills' : 'stock entries'} as Excel, in the same columns as the template. Leave the dates blank for everything.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-44"><Input label="From (optional)" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="w-44"><Input label="To (optional)" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <Button icon={Download} onClick={run} loading={busy}>Export to Excel</Button>
      </div>
    </div>
  );
}

// The "Excel" button for a page header + its window.
export function ExcelImportExport({ kind, onImported, size = 'md' }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('import');
  const [fields, setFields] = useState([]);
  const [products, setProducts] = useState([]);
  const [incomplete, setIncomplete] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const loadCount = () => excelImportService.records(kind, { limit: 1 }).then((r) => setIncomplete(r.incomplete || 0)).catch(() => {});
  useEffect(() => {
    if (!open) return;
    excelImportService.fields(kind).then((r) => setFields(r.data.fields)).catch((err) => toast.error(err.message));
    productService.names().then((r) => setProducts(r.data)).catch(() => {});
    loadCount();
  }, [open, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const tabs = [['import', 'Import'], ['incomplete', `Incomplete${incomplete ? ` (${incomplete})` : ''}`], ['history', 'History'], ['export', 'Export']];
  return (
    <>
      <Button variant="outline" size={size} icon={FileSpreadsheet} onClick={() => setOpen(true)}>Excel Import / Export</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={`${TITLES[kind]} - Excel Import / Export`} size="xl">
        <div className="flex gap-1 mb-4 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          {tabs.map(([k, label]) => (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={`px-4 h-10 text-sm font-medium border-b-2 -mb-px ${tab === k ? 'border-gold-600 text-gold-700' : 'border-transparent'}`}
              style={tab === k ? {} : { color: 'var(--text-secondary)' }}>{label}</button>
          ))}
        </div>
        {tab === 'import' && <ImportTab kind={kind} fields={fields} products={products} onImported={(d) => { setRefreshKey((x) => x + 1); loadCount(); productService.names().then((r) => setProducts(r.data)).catch(() => {}); if (d.incomplete) setTab('incomplete'); onImported?.(d); }} />}
        {tab === 'incomplete' && <IncompleteTab kind={kind} fields={fields} products={products} onChanged={() => { loadCount(); onImported?.(); }} />}
        {tab === 'history' && <HistoryTab kind={kind} refreshKey={refreshKey} />}
        {tab === 'export' && <ExportBox kind={kind} />}
      </Modal>
    </>
  );
}

export default ExcelImportExport;

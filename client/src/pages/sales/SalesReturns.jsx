import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { PageHeader, DataTable, Button, Modal, SearchBox, Select } from '../../components/ui/index.js';
import { salesService } from '../../services/index.js';
import { formatCurrency, formatDate } from '../../utils/format.js';
import { DocumentPreview, PrintButton } from '../../components/DocumentPreview.jsx';

export function SalesReturns() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [matches, setMatches] = useState([]);
  const [selectedSale, setSelectedSale] = useState(null);
  const [returnQty, setReturnQty] = useState({});
  const [restockStatus, setRestockStatus] = useState({});
  const [reasons, setReasons] = useState({});
  const [doc, setDoc] = useState(null);
  const [refundMethod, setRefundMethod] = useState('cash');
  const [saving, setSaving] = useState(false);

  function load() {
    setLoading(true);
    salesService.listReturns({ limit: 25 }).then((r) => setRows(r.data)).finally(() => setLoading(false));
  }
  useEffect(load, []);

  useEffect(() => {
    if (!invoiceSearch.trim()) { setMatches([]); return; }
    salesService.list({ search: invoiceSearch, status: 'completed,partially_returned', limit: 8 }).then((r) => setMatches(r.data));
  }, [invoiceSearch]);

  async function selectSale(sale) {
    const res = await salesService.getOne(sale._id);
    setSelectedSale(res.data);
    setReturnQty({}); setRestockStatus({}); setReasons({});
  }

  async function handleSubmit(e) {
    e.preventDefault();
    // One entry per bill line (a product can be on a bill more than once, e.g. different brands or units).
    const items = selectedSale.items
      .map((it, i) => ({ it, i }))
      .filter(({ i }) => Number(returnQty[i]) > 0)
      .map(({ i }) => ({ lineIndex: i, quantity: Number(returnQty[i]), restockStatus: restockStatus[i] || 'restocked', reason: reasons[i]?.trim() || undefined }));
    if (!items.length) { toast.error('Enter a return quantity for at least one item.'); return; }
    setSaving(true);
    try {
      const res = await salesService.createReturn({ saleId: selectedSale._id, items, refundMethod });
      const r = res.data;
      toast.success(r.dueAdjusted > 0 ? `Return saved: ${formatCurrency(r.dueAdjusted)} taken off the amount due, ${formatCurrency(r.refundPaid)} refunded.` : 'Sales return processed.');
      setCreateOpen(false); setSelectedSale(null); setInvoiceSearch('');
      load();
      setDoc({ kind: 'sales-return', id: r._id, title: `Sales Return ${r.returnNumber}` });
    } catch (err) { toast.error(err.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <PageHeader title="Sales Returns" crumbs={[{ label: 'Sales' }, { label: 'Returns' }]} actions={<Button onClick={() => setCreateOpen(true)}>New Return</Button>} />

      <DataTable
        loading={loading}
        rows={rows}
        emptyTitle="No sales returns yet."
        columns={[
          { key: 'returnNumber', header: 'Return #', render: (r) => <span className="font-mono text-xs">{r.returnNumber}</span> },
          { key: 'sale', header: 'Original Invoice', render: (r) => r.sale?.invoiceNumber },
          { key: 'customer', header: 'Customer', render: (r) => r.customer?.name || 'Walk-in' },
          { key: 'createdAt', header: 'Date', render: (r) => formatDate(r.createdAt) },
          { key: 'totalRefund', header: 'Return value', render: (r) => formatCurrency(r.totalRefund) },
          { key: 'dueAdjusted', header: 'Off amount due', render: (r) => (r.dueAdjusted > 0 ? formatCurrency(r.dueAdjusted) : '-') },
          { key: 'refundPaid', header: 'Refunded', render: (r) => `${formatCurrency(r.refundPaid ?? r.totalRefund)} ${String(r.refundMethod || '').replace('_', ' ')}` },
          { key: 'doc', header: '', render: (r) => <PrintButton kind="sales-return" id={r._id} title={`Sales Return ${r.returnNumber}`} label="Print" /> },
        ]}
      />

      <Modal open={createOpen} onClose={() => { setCreateOpen(false); setSelectedSale(null); }} title="New Sales Return" size="lg"
        footer={selectedSale && <><Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button><Button type="submit" form="sr-form" loading={saving}>Process Return</Button></>}
      >
        {!selectedSale ? (
          <div>
            <SearchBox value={invoiceSearch} onChange={setInvoiceSearch} placeholder="Search invoice number..." />
            <div className="mt-3 space-y-1.5">
              {matches.map((s) => (
                <button key={s._id} onClick={() => selectSale(s)} className="w-full flex justify-between px-3 py-2.5 rounded-lg hover:bg-gold-50 text-sm text-left border" style={{ borderColor: 'var(--border-subtle)' }}>
                  <span className="font-mono text-xs">{s.invoiceNumber}</span>
                  <span>{s.customer?.name || 'Walk-in'}</span>
                  <span>{formatCurrency(s.grandTotal)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <form id="sr-form" onSubmit={handleSubmit} className="space-y-4">
            <p className="text-sm">Returning against <strong>{selectedSale.invoiceNumber}</strong>{selectedSale.amountDue > 0 ? <span className="text-rose-600"> &middot; {formatCurrency(selectedSale.amountDue)} still due on this bill - the return is first taken off that</span> : null}</p>
            <table className="w-full text-sm">
              <thead><tr className="text-xs" style={{ color: 'var(--text-muted)' }}><th className="text-left py-1">Item</th><th className="text-right">Sold Qty</th><th className="text-right">Return Qty</th><th className="text-right">Restock?</th><th className="text-left pl-2">Reason</th></tr></thead>
              <tbody>
                {selectedSale.items.map((it, idx) => {
                  const pid = idx;
                  return (
                    <tr key={pid} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                      <td className="py-1.5">{it.productName}{it.brandName ? <span style={{ color: 'var(--text-muted)' }}> - {it.brandName}</span> : null}</td>
                      <td className="text-right">{it.quantity} {it.unit || ''}</td>
                      <td className="text-right">
                        <input type="number" min={0} max={it.quantity} step="any" value={returnQty[pid] || ''}
                          onChange={(e) => setReturnQty((s) => ({ ...s, [pid]: e.target.value }))}
                          className="w-16 rounded border px-1.5 py-1 text-xs text-right" style={{ borderColor: 'var(--border-subtle)' }} />
                      </td>
                      <td className="text-right">
                        <select value={restockStatus[pid] || 'restocked'} onChange={(e) => setRestockStatus((s) => ({ ...s, [pid]: e.target.value }))}
                          className="rounded border px-1.5 py-1 text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
                          <option value="restocked">Restock</option>
                          <option value="damaged">Damaged</option>
                        </select>
                      </td>
                      <td className="pl-2">
                        <input type="text" maxLength={200} placeholder="e.g. Damaged packaging" value={reasons[pid] || ''}
                          onChange={(e) => setReasons((s) => ({ ...s, [pid]: e.target.value }))}
                          className="w-full min-w-[9rem] rounded border px-1.5 py-1 text-xs" style={{ borderColor: 'var(--border-subtle)' }} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Select label="Refund Method" value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)}>
              <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank Transfer</option><option value="store_credit">Store Credit</option>
            </Select>
          </form>
        )}
      </Modal>
      <DocumentPreview doc={doc} onClose={() => setDoc(null)} />
    </div>
  );
}

export default SalesReturns;

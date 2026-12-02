import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Printer, Download, FileText, FileSpreadsheet } from 'lucide-react';
import { Button, Modal } from './ui/index.js';
import { docService, EXCEL_DOC_KINDS } from '../services/index.js';

// Preview of a printable A4 document. The preview IS the PDF the server makes, so what is printed or downloaded looks
// exactly like what is shown. Purchase Order, Purchase Invoice, Sales Invoice and Sales Return also export to Excel.
// doc: { kind, id, title } for business documents (kind: order | invoice | return | extra | extra-import |
// sales-invoice | sales-return), or { url, params, title } for any other PDF endpoint (reports).
function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DocumentPreview({ doc, onClose }) {
  const [src, setSrc] = useState(null);
  const [blob, setBlob] = useState(null);
  const [exporting, setExporting] = useState(false);
  const frame = useRef(null);

  useEffect(() => {
    if (!doc) return undefined;
    let url;
    setSrc(null); setBlob(null);
    (doc.kind ? docService.document(doc.kind, doc.id) : docService.pdf(doc.url, doc.params))
      .then((b) => { setBlob(b); url = URL.createObjectURL(b); setSrc(url); })
      .catch((err) => { toast.error(err.message); onClose(); });
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const base = (doc?.title || 'document').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  const canExcel = !!doc?.kind && EXCEL_DOC_KINDS.includes(doc.kind);

  function print() {
    try { frame.current?.contentWindow?.focus(); frame.current?.contentWindow?.print(); } catch { window.open(src, '_blank'); }
  }
  async function exportExcel() {
    setExporting(true);
    try { saveBlob(await docService.document(doc.kind, doc.id, 'xlsx'), `${base}.xlsx`); } catch (err) { toast.error(err.message); } finally { setExporting(false); }
  }

  return (
    <Modal open={!!doc} onClose={onClose} title={doc?.title || 'Document'} size="xl"
      footer={(
        <>
          {canExcel && <Button variant="outline" icon={FileSpreadsheet} onClick={exportExcel} loading={exporting}>Export Excel</Button>}
          <Button variant="outline" icon={Download} onClick={() => blob && saveBlob(blob, `${base}.pdf`)} disabled={!src}>Download PDF</Button>
          <Button icon={Printer} onClick={print} disabled={!src}>Print</Button>
        </>
      )}
    >
      {src ? (
        <iframe ref={frame} title={doc?.title || 'Document preview'} src={src} className="w-full rounded-lg border" style={{ height: '70vh', borderColor: 'var(--border-subtle)' }} />
      ) : (
        <div className="h-[50vh] flex items-center justify-center gap-2 text-sm" style={{ color: 'var(--text-muted)' }}><FileText size={16} /> Preparing the document…</div>
      )}
    </Modal>
  );
}

// Small button that opens the preview (Print / Download PDF / Export Excel inside).
export function PrintButton({ kind, id, title, size = 'sm', label = 'Print / PDF / Excel', variant = 'outline' }) {
  const [open, setOpen] = useState(null);
  return (
    <>
      <Button size={size} variant={variant} icon={Printer} onClick={(e) => { e.stopPropagation(); setOpen({ kind, id, title }); }}>{label}</Button>
      <DocumentPreview doc={open} onClose={() => setOpen(null)} />
    </>
  );
}

export default DocumentPreview;

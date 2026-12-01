import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Printer, Download, FileText } from 'lucide-react';
import { Button, Modal } from './ui/index.js';
import { docService } from '../services/index.js';

// Preview of a printable A4 document (Purchase Order / Invoice / Return / Extra Purchase, report PDFs). The preview
// IS the PDF the server makes, so what is printed or downloaded looks exactly like what is shown.
// doc: { kind, id, title } for purchase documents, or { url, params, title } for any PDF endpoint.
export function DocumentPreview({ doc, onClose }) {
  const [src, setSrc] = useState(null);
  const [blob, setBlob] = useState(null);
  const frame = useRef(null);

  useEffect(() => {
    if (!doc) return undefined;
    let url;
    setSrc(null);
    (doc.kind ? docService.purchaseDoc(doc.kind, doc.id) : docService.pdf(doc.url, doc.params))
      .then((b) => { setBlob(b); url = URL.createObjectURL(b); setSrc(url); })
      .catch((err) => { toast.error(err.message); onClose(); });
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const fileName = `${(doc?.title || 'document').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pdf`;
  function download() {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = src; a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
  }
  function print() {
    try { frame.current?.contentWindow?.focus(); frame.current?.contentWindow?.print(); } catch { window.open(src, '_blank'); }
  }

  return (
    <Modal open={!!doc} onClose={onClose} title={doc?.title || 'Document'} size="xl"
      footer={(
        <>
          <Button variant="outline" icon={Download} onClick={download} disabled={!src}>Download PDF</Button>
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

// Small "Print / PDF" button that opens the preview.
export function PrintButton({ kind, id, title, size = 'sm', label = 'Print / PDF' }) {
  const [open, setOpen] = useState(null);
  return (
    <>
      <Button size={size} variant="outline" icon={Printer} onClick={(e) => { e.stopPropagation(); setOpen({ kind, id, title }); }}>{label}</Button>
      <DocumentPreview doc={open} onClose={() => setOpen(null)} />
    </>
  );
}

export default DocumentPreview;

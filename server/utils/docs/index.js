import Settings from '../../models/Settings.js';
import { shopBrand } from '../shopBrand.js';
import { requireId, oneOf } from '../validate.js';
import purchaseOrder from './purchaseOrder.js';
import purchaseInvoice from './purchaseInvoice.js';
import salesInvoice from './salesInvoice.js';
import salesReturn from './salesReturn.js';

// The four business documents, each with its own template (layout + Excel structure).
export const DOCUMENTS = {
  'purchase-order': purchaseOrder,
  'purchase-invoice': purchaseInvoice,
  'sales-invoice': salesInvoice,
  'sales-return': salesReturn,
};

// Shop details for every document, read at the moment the document is made (Settings > System Settings).
export async function companyForDocs() {
  const s = (await Settings.findOne().lean()) || {};
  const brand = shopBrand(s);
  return { ...s, companyName: brand.name, shortName: brand.shortName, gstType: s.gstType || 'intra' };
}

const MIME = { pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

// Builds and sends one document. format: pdf (default) | xlsx. PDFs open inline (preview + print) unless ?download=1.
export async function sendDocument(req, res, type) {
  const tpl = DOCUMENTS[type];
  requireId(req.params.id, 'Document');
  const format = oneOf(req.query.format || 'pdf', ['pdf', 'xlsx'], 'Format');
  const [data, company] = await Promise.all([tpl.load(req.params.id), companyForDocs()]);
  const body = format === 'xlsx' ? await tpl.xlsx(data, company) : await tpl.pdf(data, company);
  const name = `${type}-${data.number || req.params.id}`.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  const inline = format === 'pdf' && !req.query.download;
  res.setHeader('Content-Type', MIME[format]);
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name}.${format}"`);
  res.setHeader('Content-Length', body.length);
  res.send(body);
}

export default { DOCUMENTS, sendDocument, companyForDocs };

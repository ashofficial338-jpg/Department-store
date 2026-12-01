import { Router } from 'express';
import {
  createPurchase, listPurchases, getPurchase, approvePurchase, receiveGoods, payVendor,
  updatePurchase, cancelPurchase, quickProduct, quickBrand,
  listPurchaseInvoices, getPurchaseInvoice, payPurchaseInvoice,
  listPurchaseReturns, getPurchaseReturn,
} from '../controllers/purchaseController.js';
import {
  createPurchaseEntry, updatePurchaseEntry, cancelPurchaseEntry, returnPurchaseEntry,
  createInvoice, updateInvoice, createReturn, cancelReturn,
} from '../controllers/purchaseEntryController.js';
import { printPurchaseDoc } from '../controllers/purchaseDocController.js';
import { protect, requirePermission, adminOnly } from '../middleware/auth.js';

const router = Router();
router.use(protect);

// Vendor payments are also made from Finance > Payables.
router.post('/:id/pay', requirePermission('purchasing', 'finance'), payVendor);
router.post('/invoices/:id/pay', requirePermission('purchasing', 'finance'), payPurchaseInvoice);
// DC staff pick the purchase invoice / return an Inward or Outward DC is raised against.
router.get('/invoices', requirePermission('purchasing', 'dc'), listPurchaseInvoices);
router.get('/invoices/:id', requirePermission('purchasing', 'dc'), getPurchaseInvoice);
router.get('/returns', requirePermission('purchasing', 'dc'), listPurchaseReturns);
router.get('/returns/:id', requirePermission('purchasing', 'dc'), getPurchaseReturn);
// Printable A4 PDF of a PO, invoice, return or extra purchase (inline; ?download=1 to save).
router.get('/print/:kind/:id', requirePermission('purchasing', 'dc', 'reports'), printPurchaseDoc);
router.use(requirePermission('purchasing'));

// One-step Purchase Entry (order + invoice + inward DC together; stock and supplier balance update at once).
router.post('/entry', createPurchaseEntry);
router.put('/entry/:id', adminOnly, updatePurchaseEntry);
router.post('/entry/:id/cancel', adminOnly, cancelPurchaseEntry);
router.post('/entry/:id/return', returnPurchaseEntry);
// Confirming an invoice adds its goods to stock; confirming a return takes them out (unless asked to wait for a DC).
router.post('/invoices', createInvoice);
router.put('/invoices/:id', adminOnly, updateInvoice);
router.post('/invoices/:id/cancel', adminOnly, cancelPurchaseEntry);
router.post('/returns', createReturn);
router.post('/returns/:id/cancel', adminOnly, cancelReturn);
router.get('/', listPurchases);
router.get('/:id', getPurchase);
router.post('/', createPurchase);
// Quick entry from the purchase screen (find-or-create: existing names are re-used, never duplicated).
router.post('/quick/product', quickProduct);
router.post('/quick/brand', quickBrand);
router.post('/:id/approve', approvePurchase);
// Changing or cancelling an existing order is for administrators; other users send an Edit Request.
router.put('/:id', adminOnly, updatePurchase);
router.delete('/:id', adminOnly, cancelPurchase);
router.post('/:id/receive', receiveGoods); // retired: answers with a pointer to Inward DC

export default router;

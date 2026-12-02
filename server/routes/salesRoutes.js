import { Router } from 'express';
import {
  previewSale, createSale, createSimpleBill, resumeSale, listSales, getSale, heldSales, cancelSale,
  createSalesReturn, listSalesReturns,
} from '../controllers/salesController.js';
import { protect, requirePermission, adminOnly } from '../middleware/auth.js';
import catchAsync from '../utils/catchAsync.js';
import { sendDocument } from '../utils/docs/index.js';

const router = Router();
router.use(protect, requirePermission('sales', 'pos'));

router.post('/preview', previewSale);
router.post('/simple', requirePermission('pos'), createSimpleBill);
router.get('/held', heldSales);
router.get('/returns', requirePermission('sales'), listSalesReturns);
// A4 Sales Invoice / Sales Return documents: PDF (inline for preview + print, ?download=1) or ?format=xlsx.
router.get('/print/invoice/:id', catchAsync((req, res) => sendDocument(req, res, 'sales-invoice')));
router.get('/print/return/:id', requirePermission('sales'), catchAsync((req, res) => sendDocument(req, res, 'sales-return')));
router.post('/returns', requirePermission('sales'), createSalesReturn);
router.get('/', listSales);
router.get('/:id', getSale);
router.post('/', createSale);
router.post('/:id/resume', resumeSale);
// Cancelling a saved bill changes an existing record: administrators only.
router.post('/:id/cancel', adminOnly, cancelSale);

export default router;

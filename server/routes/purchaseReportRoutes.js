import { Router } from 'express';
import { purchaseReport } from '../controllers/purchaseReportController.js';
import { protect, requirePermission } from '../middleware/auth.js';

// Purchase & Stock reports: orders, invoices, returns, inward, stock, ledger, supplier, extra (?format=pdf|xlsx|csv).
const router = Router();
router.use(protect, requirePermission('purchasing', 'reports', 'inventory'));
router.get('/:type', purchaseReport);

export default router;

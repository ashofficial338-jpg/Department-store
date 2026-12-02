import { Router } from 'express';
import {
  stockOverview, lowStock, expiryManagement, stockLedger, adjustStock,
  createStockTransfer, completeStockTransfer, listStockTransfers, locationsList,
  stockReportFilterOptions, stockReport, exportStockReport,
} from '../controllers/inventoryController.js';
import { createStockEntry, listStockEntries } from '../controllers/stockEntryController.js';
import { stockDashboard, exportLedger } from '../controllers/inventoryDashboardController.js';
import { protect, requirePermission } from '../middleware/auth.js';

const router = Router();
router.use(protect);

// Location list feeds dropdowns on DC and purchasing screens; everything else needs the inventory module.
router.get('/locations', locationsList);
router.use(requirePermission('inventory'));

router.get('/overview', stockOverview);
router.get('/low-stock', lowStock);
router.get('/expiry', expiryManagement);
router.get('/ledger', stockLedger);
router.get('/ledger/export', exportLedger);
// Stock Overview dashboard: cards + low-stock / expiring / recent-movement lists (same figures as the report pages).
router.get('/dashboard', stockDashboard);
router.post('/adjust', adjustStock);
// Stock Entry: Opening Stock / Stock Addition / Stock Adjustment / Damaged Stock, and its history.
router.post('/stock-entry', createStockEntry);
router.get('/stock-entries', listStockEntries);

router.get('/report/options', stockReportFilterOptions);
router.get('/report/export', exportStockReport);
router.get('/report', stockReport);

router.get('/transfers', listStockTransfers);
router.post('/transfers', createStockTransfer);
router.post('/transfers/:id/complete', completeStockTransfer);

export default router;

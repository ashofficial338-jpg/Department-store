import { Router } from 'express';
import {
  downloadTemplate, uploadFile, confirmUpload, cancelUpload, listUploads, errorReport,
} from '../controllers/stockUploadController.js';
import { importUpload } from '../controllers/excelImportController.js';
import { protect, requirePermission } from '../middleware/auth.js';

// Bulk Stock Upload (Inventory > Stock Entry): template, upload -> preview, confirm, history, error report.
const router = Router();
router.use(protect, requirePermission('inventory'));

router.get('/template', downloadTemplate);
router.get('/history', listUploads);
router.post('/upload', importUpload, uploadFile);
router.post('/:id/confirm', confirmUpload);
router.get('/:id/errors', errorReport);
router.delete('/:id', cancelUpload);

export default router;

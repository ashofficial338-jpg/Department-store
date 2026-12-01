import { Router } from 'express';
import {
  listFields, downloadTemplate, exportEntries, importUpload, uploadFile, checkRows, confirmImport, cancelPreview,
  listImports, downloadOriginal, listRecords, updateRecord, discardRecord,
} from '../controllers/excelImportController.js';
import { protect, requirePermission } from '../middleware/auth.js';

// Excel Import / Export for Purchase (/purchase), Sale (/sale) and Stock Entry (/stock). Each action also checks
// the section's own permission (purchasing / pos-sales / inventory) in the controller.
const router = Router();
router.use(protect, requirePermission('purchasing', 'pos', 'sales', 'inventory'));

router.post('/imports/:id/confirm', confirmImport);
router.delete('/imports/:id', cancelPreview);
router.get('/imports/:id/file', downloadOriginal);
router.put('/records/:id', updateRecord);
router.post('/records/:id/discard', discardRecord);
router.get('/:kind/fields', listFields);
router.get('/:kind/template', downloadTemplate);
router.get('/:kind/export', exportEntries);
router.post('/:kind/upload', importUpload, uploadFile);
router.post('/:kind/check', checkRows);
router.get('/:kind/imports', listImports);
router.get('/:kind/records', listRecords);

export default router;

import mongoose from 'mongoose';

// One Excel upload for Purchase, Sale or Stock Entry (import history). The original file is kept for download.
const excelImportSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['purchase', 'sale', 'stock'], required: true },
    importNumber: { type: String, unique: true, sparse: true }, // XL/2627/000001, given when confirmed
    fileName: { type: String, required: true },
    fileSize: Number,
    fileHash: String, // sha256 of the file - warns when the same file is uploaded again
    file: { type: Buffer, select: false },
    // preview = uploaded, waiting for Confirm; importing = being saved; imported; cancelled = preview discarded
    status: { type: String, enum: ['preview', 'importing', 'imported', 'cancelled'], default: 'preview' },
    totalRecords: { type: Number, default: 0 },
    imported: { type: Number, default: 0 }, // rows saved as real purchases / bills / stock entries
    incomplete: { type: Number, default: 0 }, // rows kept to finish later
    failed: { type: Number, default: 0 },
    documents: { type: Number, default: 0 }, // purchases / bills created
    totalValue: { type: Number, default: 0 },
    // 'stock-upload' = the bulk Stock Upload template (Inventory > Stock Entry); blank = the general Excel import.
    source: { type: String, trim: true },
    // Stock Upload summary: { valid, invalid, newProducts, existingProducts, totalQuantity, posted, failedRows }.
    stats: { type: mongoose.Schema.Types.Mixed },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    importedAt: Date,
  },
  { timestamps: true }
);

excelImportSchema.index({ kind: 1, status: 1, createdAt: -1 });

const ExcelImport = mongoose.model('ExcelImport', excelImportSchema);
export default ExcelImport;

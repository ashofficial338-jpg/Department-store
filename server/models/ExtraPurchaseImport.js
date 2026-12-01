import mongoose from 'mongoose';

// One Excel upload of Extra Purchases (import history). The original file is kept so it can be downloaded again.
const extraPurchaseImportSchema = new mongoose.Schema(
  {
    importNumber: { type: String, unique: true, sparse: true }, // EXI/2627/000001 (given on confirm)
    fileName: { type: String, required: true },
    fileType: String,
    fileSize: Number,
    file: { type: Buffer, select: false },
    // preview = uploaded, waiting for Confirm; importing = being saved; imported; cancelled = preview discarded
    status: { type: String, enum: ['preview', 'importing', 'imported', 'cancelled'], default: 'preview' },
    totalRecords: { type: Number, default: 0 },
    imported: { type: Number, default: 0 }, // saved and stock updated
    incomplete: { type: Number, default: 0 }, // saved without stock (item or quantity missing)
    failed: { type: Number, default: 0 },
    totalValue: { type: Number, default: 0 },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    importedAt: Date,
  },
  { timestamps: true }
);

extraPurchaseImportSchema.index({ status: 1, createdAt: -1 });

const ExtraPurchaseImport = mongoose.model('ExtraPurchaseImport', extraPurchaseImportSchema);
export default ExtraPurchaseImport;

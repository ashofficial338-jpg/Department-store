import mongoose from 'mongoose';

// One row of an Excel import, kept exactly as entered (`values`, all optional). "done" rows became a real
// purchase / bill / stock entry (linked below); "incomplete" rows are waiting to be finished on screen.
const importRecordSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['purchase', 'sale', 'stock'], required: true },
    import: { type: mongoose.Schema.Types.ObjectId, ref: 'ExcelImport' },
    rowNumber: Number,
    values: { type: mongoose.Schema.Types.Mixed, default: {} },
    choice: String, // item choice: 'auto' | 'none' | a product id
    status: { type: String, enum: ['done', 'incomplete', 'failed', 'discarded'], default: 'incomplete' },
    notes: [String], // why incomplete / failed, value warnings
    totalAmount: Number,
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    purchaseInvoice: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseInvoice' },
    sale: { type: mongoose.Schema.Types.ObjectId, ref: 'Sale' },
    documentNumber: String, // PINV / INV number, or the stock ledger reference
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    completedAt: Date,
  },
  { timestamps: true }
);

importRecordSchema.index({ kind: 1, status: 1, createdAt: -1 });
importRecordSchema.index({ import: 1, rowNumber: 1 });

const ImportRecord = mongoose.model('ImportRecord', importRecordSchema);
export default ImportRecord;

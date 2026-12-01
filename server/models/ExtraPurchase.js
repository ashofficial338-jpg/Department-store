import mongoose from 'mongoose';

// Extra Purchase: one purchase line brought in from an Excel upload (or completed later by hand). Kept separate
// from Purchase Orders / Invoices. Every field is optional and kept exactly as entered; stock is added only
// when the item and a quantity could be identified ("posted"), otherwise the record is "incomplete".
const extraPurchaseSchema = new mongoose.Schema(
  {
    refNumber: { type: String, required: true, unique: true }, // EXP/2627/000001
    import: { type: mongoose.Schema.Types.ObjectId, ref: 'ExtraPurchaseImport' },
    rowNumber: Number, // Excel row it came from
    // As entered (all optional)
    purchaseDate: Date,
    supplierName: { type: String, trim: true },
    invoiceNumber: { type: String, trim: true },
    itemCode: { type: String, trim: true },
    itemName: { type: String, trim: true },
    category: { type: String, trim: true },
    quantity: Number,
    unit: { type: String, trim: true },
    rate: Number,
    discountPercent: Number,
    gstRate: Number,
    totalAmount: Number,
    totalEntered: { type: Boolean, default: false }, // false = worked out from quantity x rate
    remarks: { type: String, trim: true },
    // Links found or chosen
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor' },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    // Stock posting
    status: { type: String, enum: ['posted', 'incomplete', 'failed', 'cancelled'], default: 'incomplete' },
    stockPosted: { type: Boolean, default: false },
    baseQty: Number,
    baseUnit: String,
    batch: { type: mongoose.Schema.Types.ObjectId, ref: 'Batch' },
    postedAt: Date,
    notes: [String], // why it is incomplete / failed, value warnings
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

extraPurchaseSchema.index({ import: 1, rowNumber: 1 });
extraPurchaseSchema.index({ status: 1, createdAt: -1 });
extraPurchaseSchema.index({ product: 1 });

const ExtraPurchase = mongoose.model('ExtraPurchase', extraPurchaseSchema);
export default ExtraPurchase;

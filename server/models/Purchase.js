import mongoose from 'mongoose';

const purchaseItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    brand: { type: mongoose.Schema.Types.ObjectId, ref: 'Brand' }, // optional: same product bought under different brands
    batchNumber: { type: String },
    quantity: { type: Number, required: true, min: 0.001 },
    // Unit of this line (e.g. kg, box) and how many stock (base) units one of it is - stock moves in base units.
    unit: { type: String, trim: true },
    baseUnit: { type: String, trim: true },
    baseFactor: { type: Number, default: 1 },
    decimal: { type: Boolean, default: false }, // quantity may have decimals (weight / volume / length)
    unitPrice: { type: Number, required: true }, // rate per unit after the line discount
    listPrice: { type: Number }, // rate typed on Purchase Entry before the discount
    discountPercent: { type: Number, default: 0 },
    gstRate: { type: Number, default: 0 },
    manufacturingDate: Date,
    expiryDate: Date,
    taxableAmount: Number,
    taxAmount: Number,
    totalAmount: Number,
    invoicedQuantity: { type: Number, default: 0 }, // billed on Purchase Invoices against this PO
    receivedQuantity: { type: Number, default: 0 }, // accepted on submitted Inward DCs
  },
  { _id: false }
);

const purchaseSchema = new mongoose.Schema(
  {
    poNumber: { type: String, required: true, unique: true },
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true },
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store' },
    distributionCenter: { type: mongoose.Schema.Types.ObjectId, ref: 'DistributionCenter' },
    items: [purchaseItemSchema],
    subtotal: Number,
    taxAmount: Number,
    grandTotal: Number,
    amountPaid: { type: Number, default: 0 },
    // Value of Purchase Returns (debit notes) against this order - reduces what is payable.
    returnedAmount: { type: Number, default: 0 },
    // Value billed on Purchase Invoices (what is payable). No default on purpose: orders from before the
    // invoice flow have none and stay payable at their full value (see utils/payables.js).
    invoicedAmount: { type: Number },
    status: {
      type: String,
      // draft -> approved -> partially_invoiced -> invoiced. 'ordered' / 'partially_received' / 'received'
      // are kept for orders made before the Purchase Invoice flow ('ordered' counts as approved).
      enum: ['draft', 'approved', 'ordered', 'partially_invoiced', 'partially_received', 'received', 'invoiced', 'cancelled'],
      default: 'draft',
    },
    invoiceNumber: { type: String }, // vendor's invoice number
    // 'entry' = made on the one-step Purchase Entry screen (order, invoice and inward DC created together).
    entryType: { type: String, enum: ['order', 'entry'], default: 'order' },
    orderedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    notes: { type: String },
    expectedDeliveryDate: { type: Date }, // optional, printed on the Purchase Order
  },
  { timestamps: true }
);

purchaseSchema.index({ vendor: 1 });
purchaseSchema.index({ createdAt: -1 });

const Purchase = mongoose.model('Purchase', purchaseSchema);
export default Purchase;

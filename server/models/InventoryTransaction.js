import mongoose from 'mongoose';

// Immutable audit trail of every stock movement in the system.
const inventoryTransactionSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    batch: { type: mongoose.Schema.Types.ObjectId, ref: 'Batch' },
    quantity: { type: Number, required: true }, // positive = in, negative = out
    type: {
      type: String,
      required: true,
      enum: [
        'purchase_receipt', 'sale', 'sale_return', 'purchase_return',
        'stock_adjustment', 'stock_transfer_out', 'stock_transfer_in',
        'inward_dc', 'outward_dc', 'opening_stock', 'damage', 'expiry_writeoff', 'purchase_cancel',
        'extra_purchase', 'extra_purchase_cancel', 'purchase_return_cancel',
      ],
    },
    source: { type: mongoose.Schema.Types.ObjectId, refPath: 'sourceModel' },
    sourceModel: { type: String, enum: ['Store', 'DistributionCenter'] },
    destination: { type: mongoose.Schema.Types.ObjectId, refPath: 'destinationModel' },
    destinationModel: { type: String, enum: ['Store', 'DistributionCenter'] },
    referenceType: { type: String }, // e.g. 'Sale', 'Purchase', 'StockTransfer'
    referenceId: { type: mongoose.Schema.Types.ObjectId },
    referenceNumber: { type: String },
    notes: { type: String },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // Stock Entry / Excel stock upload details (optional): purchase price per stock unit and where the stock came from.
    unitCost: { type: Number, min: 0 },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor' },
    supplierName: { type: String, trim: true },
    // One id per entry from the screen / per upload row: the same entry can never be posted twice.
    requestId: { type: String, trim: true, maxlength: 120 },
    // When the entry was actually recorded (createdAt is the entry date, which may be back-dated).
    recordedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

inventoryTransactionSchema.index({ requestId: 1 }, { unique: true, partialFilterExpression: { requestId: { $type: 'string' } } });

inventoryTransactionSchema.index({ product: 1, createdAt: -1 });
inventoryTransactionSchema.index({ type: 1 });
// Opening/closing stock for ITR sums movements after a date across all products.
inventoryTransactionSchema.index({ createdAt: -1 });
inventoryTransactionSchema.index({ referenceType: 1, referenceId: 1 });

const InventoryTransaction = mongoose.model('InventoryTransaction', inventoryTransactionSchema);
export default InventoryTransaction;

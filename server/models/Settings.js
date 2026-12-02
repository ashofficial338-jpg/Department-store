import mongoose from 'mongoose';

// Singleton settings document (findOne with no filter always returns this one doc).
const settingsSchema = new mongoose.Schema(
  {
    // Shop Name: printed on every invoice, receipt, PDF and report and shown across the app (see utils/shopBrand.js).
    companyName: { type: String, default: 'ARKA MART', trim: true },
    // Short Name: used where space is tight (browser tab, logo badges). Blank = use the Shop Name.
    shortName: { type: String, default: '', trim: true, maxlength: 20 },
    logo: { type: String, default: '' },
    address: { type: String, default: '' },
    gstin: { type: String, default: '' },
    // Shop contact details printed on invoices and other documents (optional).
    phone: { type: String, default: '', trim: true },
    email: { type: String, default: '', trim: true, lowercase: true },
    pan: { type: String, default: '' },
    currency: { type: String, default: 'INR' },
    currencySymbol: { type: String, default: '₹' },
    financialYearStartMonth: { type: Number, default: 4 }, // April
    invoicePrefix: { type: String, default: 'INV' },
    // Billing GST type (Products > Pricing & GST): 'intra' = CGST + SGST (half each), 'inter' = IGST.
    gstType: { type: String, enum: ['intra', 'inter'], default: 'intra' },
    // Units added by the admin in Product Master (see utils/units.js). family: mass / volume (factor = size in g / ml) or pack.
    customUnits: [{
      _id: false,
      code: { type: String, trim: true, lowercase: true },
      label: { type: String, trim: true },
      short: { type: String, trim: true },
      family: { type: String, enum: ['mass', 'volume', 'each', 'length', 'pack'], default: 'pack' },
      factor: { type: Number, min: 0 },
    }],
    lowStockThresholdDefault: { type: Number, default: 10 },
    // Mandatory fields chosen by administrators: { entity: { field: true } } (everything non-essential is optional by default).
    fieldRules: { type: mongoose.Schema.Types.Mixed, default: {} },
    paymentMethods: {
      type: [String],
      default: ['cash', 'upi', 'card', 'bank_transfer', 'credit'],
    },
    notificationSettings: {
      lowStock: { type: Boolean, default: true },
      expiry: { type: Boolean, default: true },
      pendingApprovals: { type: Boolean, default: true },
    },
  },
  { timestamps: true }
);

const Settings = mongoose.model('Settings', settingsSchema);
export default Settings;

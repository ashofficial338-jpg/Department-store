import Vendor from '../models/Vendor.js';
import ApiError from './ApiError.js';

// Since 2026-12-01 verification is a status badge only: any active vendor that was not rejected can be bought
// from, invoiced, received from, returned to and paid. Rejected or inactive vendors stay blocked.
// `action` completes the sentence "Cannot <action>".
export async function assertVerifiedVendor(vendorId, action = 'use this vendor') {
  const v = await Vendor.findById(vendorId).select('name verificationStatus status').lean();
  if (!v) throw new ApiError(400, 'Selected vendor was not found.');
  if (v.status === 'inactive') throw new ApiError(400, `Cannot ${action}: vendor "${v.name}" is inactive.`);
  if (v.verificationStatus === 'rejected') {
    throw new ApiError(400, `Cannot ${action}: vendor "${v.name}" was rejected in verification.`);
  }
  return v;
}

export default assertVerifiedVendor;

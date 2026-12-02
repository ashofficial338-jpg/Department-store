import Purchase from '../models/Purchase.js';
import { PAYABLE_STATUSES, BILLED_EXPR } from '../utils/payables.js';
import InwardDC from '../models/InwardDC.js';
import OutwardDC from '../models/OutwardDC.js';
import Sale from '../models/Sale.js';
import catchAsync from '../utils/catchAsync.js';
import EditRequest from '../models/EditRequest.js';
import Vendor from '../models/Vendor.js';
import { isFullAccessRole } from '../services/permissionService.js';
import { stockAlertCounts } from '../services/stockReport.js';

// Computed live (no separate notifications collection) so the badge is always accurate.
export const listNotifications = catchAsync(async (req, res) => {
  const notifications = [];

  // Administrators: change requests and new suppliers waiting for them.
  if (isFullAccessRole(req.user?.role)) {
    const [requests, vendors] = await Promise.all([
      EditRequest.countDocuments({ status: 'pending' }),
      Vendor.countDocuments({ verificationStatus: 'pending', status: { $ne: 'inactive' } }),
    ]);
    if (requests) notifications.push({ type: 'approval', severity: 'warning', message: `${requests} edit request(s) waiting for your approval.`, link: '/edit-requests' });
    if (vendors) notifications.push({ type: 'approval', severity: 'info', message: `${vendors} supplier(s) waiting for verification.`, link: '/purchasing/vendors' });
  }

  // Same counts as the Low Stock / Expiry Management pages and the Stock Overview cards.
  const alerts = await stockAlertCounts({ expiringDays: 30 });
  if (alerts.lowStock) notifications.push({ type: 'low_stock', severity: 'warning', message: `${alerts.lowStock} product(s) are at or below their minimum stock level.`, link: '/inventory/low-stock' });
  if (alerts.outOfStock) notifications.push({ type: 'out_of_stock', severity: 'critical', message: `${alerts.outOfStock} product(s) are out of stock.`, link: '/inventory/low-stock' });
  if (alerts.expired) notifications.push({ type: 'expiry', severity: 'critical', message: `${alerts.expired} batch(es) have expired with stock left.`, link: '/inventory/expiry-management' });
  if (alerts.expiring) notifications.push({ type: 'expiry', severity: 'warning', message: `${alerts.expiring} batch(es) expiring within 30 days.`, link: '/inventory/expiry-management' });

  const pendingPayments = await Purchase.countDocuments({ status: { $in: PAYABLE_STATUSES }, $expr: { $lt: ['$amountPaid', BILLED_EXPR] } });
  if (pendingPayments) notifications.push({ type: 'pending_payment', severity: 'info', message: `${pendingPayments} vendor invoice(s) have pending payment.`, link: '/finance/payables' });

  const pendingInward = await InwardDC.countDocuments({ status: 'pending' });
  if (pendingInward) notifications.push({ type: 'dc_pending', severity: 'info', message: `${pendingInward} inward DC document(s) awaiting verification.`, link: '/dc/inward' });

  const pendingOutward = await OutwardDC.countDocuments({ status: 'draft' });
  if (pendingOutward) notifications.push({ type: 'approval', severity: 'info', message: `${pendingOutward} outward DC document(s) awaiting approval.`, link: '/dc/outward' });

  const highValueCutoff = 50000;
  const highValueSales = await Sale.countDocuments({ grandTotal: { $gte: highValueCutoff }, createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } });
  if (highValueSales) notifications.push({ type: 'high_value', severity: 'info', message: `${highValueSales} high-value transaction(s) in the last 24 hours.`, link: '/sales/history' });

  res.json({ success: true, data: notifications });
});

export default { listNotifications };

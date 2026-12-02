import { PageHeader } from '../../components/ui/index.js';
import StockReportPanel from '../../components/inventory/StockReportPanel.jsx';

// Inventory > Expiry Management: expired and expiring batches with batch number, expiry date and quantity left, live.
const TYPES = [
  { key: 'expiry_all', label: 'Expired & Expiring', description: 'Expired batches with stock left, and batches expiring within the chosen window.' },
  { key: 'expiring', label: 'Expiring Soon', description: 'Batches expiring within the chosen window (Critical = 7 days, Warning = 30 days).' },
  { key: 'expired', label: 'Expired', description: 'Batches past their expiry date that still have stock - remove them from sale.' },
];

export function ExpiryManagement() {
  return (
    <div>
      <PageHeader title="Expiry Management" subtitle="Expired and expiring batches with expiry dates and quantity left. Updates automatically after every purchase, sale or return."
        crumbs={[{ label: 'Inventory' }, { label: 'Expiry Management' }]} />
      <StockReportPanel types={TYPES} batch />
    </div>
  );
}

export default ExpiryManagement;

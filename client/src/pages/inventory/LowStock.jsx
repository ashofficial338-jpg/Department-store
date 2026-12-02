import { PageHeader } from '../../components/ui/index.js';
import StockReportPanel from '../../components/inventory/StockReportPanel.jsx';

// Inventory > Low Stock: every product at or below its minimum stock level (reorder level), live.
const TYPES = [
  { key: 'reorder', label: 'Low & Out of Stock', description: 'Every product at or below its minimum stock level (set in Product Master), including out of stock.' },
  { key: 'low_stock', label: 'Low Stock', description: 'Still in stock, but at or below the minimum stock level.' },
  { key: 'out_of_stock', label: 'Out of Stock', description: 'No stock left.' },
];

export function LowStock() {
  return (
    <div>
      <PageHeader title="Low Stock" subtitle="Products to reorder, with current stock, minimum level and shortfall. Updates automatically after every sale, purchase or stock entry."
        crumbs={[{ label: 'Inventory' }, { label: 'Low Stock' }]} />
      <StockReportPanel types={TYPES} defaultStatus="active" />
    </div>
  );
}

export default LowStock;

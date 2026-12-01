import {
  LayoutDashboard, FilePlus2, ShoppingCart, ReceiptText, Undo2, History,
  Package, Tags, Award, Images, Layers, Tag,
  Boxes, SlidersHorizontal, ScrollText, AlertTriangle, CalendarClock,
  LogIn, LogOut as LogOutIcon, ListChecks,
  ClipboardList, FileText, RotateCcw, Building2,
  Landmark, ArrowDownCircle, ArrowUpCircle, Receipt, Coins, Percent, TrendingUp,
  BarChart3, FileBarChart, RefreshCcw, MapPin, FileSpreadsheet,
  PackagePlus,
  UserCog, ShieldCheck, GitPullRequestArrow, PieChart, Users, BookOpenText, ListChecks as ListChecksIcon, Percent as PercentIcon, FileCog, Settings as SettingsIcon, DatabaseZap,
} from 'lucide-react';

// module: used by requireModule() permission checks on the client (mirrors server config/permissions.js)
export const NAV_SECTIONS = [
  {
    label: null,
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard, module: 'dashboard' },
      // The two daily entries: everything else updates from these.
      { label: 'Purchase Entry', to: '/purchasing/entry', icon: PackagePlus, module: 'purchasing' },
      // EXTRA_PURCHASE_REMOVED 2026-12-01: Excel import/export now lives on Purchase Entry, Billing and Stock Adjustment.
      { label: 'Billing (Sales Entry)', to: '/pos', icon: ShoppingCart, module: 'pos' },
      { label: 'Data Entry', to: '/data-entry', icon: FilePlus2, module: 'dashboard' },
      { label: 'ITR Analysis', to: '/analytics/itr', icon: RefreshCcw, module: 'dashboard.inventory' },
    ],
  },
  {
    label: 'Sales',
    module: 'sales',
    items: [
      { label: 'Sales Invoices', to: '/sales/invoices', icon: ReceiptText, module: 'sales' },
      { label: 'Sales Returns', to: '/sales/returns', icon: Undo2, module: 'sales' },
      { label: 'Sales History', to: '/sales/history', icon: History, module: 'sales' },
      { label: 'Customers', to: '/customers', icon: Users, module: 'sales' },
    ],
  },
  {
    label: 'Products',
    module: 'products',
    items: [
      { label: 'Product Master', to: '/products', icon: Package, module: 'products' },
      { label: 'Categories', to: '/products/categories', icon: Tags, module: 'products' },
      { label: 'Brands', to: '/products/brands', icon: Award, module: 'products' },
      { label: 'Create from Image', to: '/products/from-image', icon: Images, module: 'products' },
      { label: 'Batch Management', to: '/products/batches', icon: Layers, module: 'products' },
      { label: 'Pricing & GST', to: '/products/pricing', icon: Tag, module: 'products' },
    ],
  },
  {
    label: 'Inventory',
    module: 'inventory',
    items: [
      { label: 'Rack Locator', to: '/inventory/racks', icon: MapPin, module: 'inventory' },
      { label: 'Stock Overview', to: '/inventory/overview', icon: Boxes, module: 'inventory' },
      { label: 'Stock Adjustment', to: '/inventory/adjustment', icon: SlidersHorizontal, module: 'inventory' },
      { label: 'Stock Ledger', to: '/inventory/ledger', icon: ScrollText, module: 'inventory' },
      { label: 'Low Stock', to: '/inventory/low-stock', icon: AlertTriangle, module: 'inventory' },
      { label: 'Expiry Management', to: '/inventory/expiry-management', icon: CalendarClock, module: 'inventory' },
      { label: 'Stock Reports', to: '/inventory/reports', icon: FileSpreadsheet, module: 'inventory' },
    ],
  },
  {
    label: 'Purchasing',
    module: 'purchasing',
    items: [
      { label: 'Vendor Management', to: '/purchasing/vendors', icon: Building2, module: 'vendors' },
      { label: 'Purchase & Stock Reports', to: '/reports/purchase-stock', icon: FileText, module: 'purchasing' },
      { label: 'Purchase Analysis', to: '/reports/purchase-analysis', icon: PieChart, module: 'purchasing' },
    ],
  },
  {
    label: 'Finance',
    module: 'finance',
    items: [
      { label: 'Accounts', to: '/finance/accounts', icon: Landmark, module: 'finance' },
      { label: 'Receivables', to: '/finance/receivables', icon: ArrowDownCircle, module: 'finance' },
      { label: 'Payables', to: '/finance/payables', icon: ArrowUpCircle, module: 'finance' },
      { label: 'Customer & Supplier Ledgers', to: '/finance/ledgers', icon: BookOpenText, module: 'finance' },
      { label: 'Expenses', to: '/finance/expenses', icon: Receipt, module: 'finance' },
      { label: 'Cash & Bank', to: '/finance/cash-bank', icon: Coins, module: 'finance' },
      { label: 'GST', to: '/finance/gst', icon: Percent, module: 'finance' },
      { label: 'Profit & Loss', to: '/finance/profit-loss', icon: TrendingUp, module: 'finance' },
    ],
  },
  {
    label: 'Reports',
    module: 'reports',
    items: [
      { label: 'Purchase & Stock Reports', to: '/reports/purchase-stock', icon: FileText, module: 'reports' },
      { label: 'Analytics & Exports', to: '/reports/analytics', icon: BarChart3, module: 'reports' },
      { label: 'Purchase Analysis', to: '/reports/purchase-analysis', icon: PieChart, module: 'reports' },
      { label: 'Reports Center', to: '/reports', icon: FileBarChart, module: 'reports' },
    ],
  },
  {
    // Step-by-step documents. Purchase Entry creates these automatically; use them only for special cases
    // (order now / bill later, part deliveries, returns against older bills).
    label: 'Advanced',
    items: [
      { label: 'Purchase Orders', to: '/purchasing/orders', icon: ClipboardList, module: 'purchasing' },
      { label: 'Purchase Invoices', to: '/purchasing/invoices', icon: FileText, module: 'purchasing' },
      { label: 'Purchase Returns', to: '/purchasing/returns', icon: RotateCcw, module: 'purchasing' },
      { label: 'Inward DC', to: '/dc/inward', icon: LogIn, module: 'dc' },
      { label: 'Outward DC', to: '/dc/outward', icon: LogOutIcon, module: 'dc' },
      { label: 'DC History', to: '/dc/history', icon: ListChecks, module: 'dc' },
    ],
  },
  {
    label: 'Settings',
    module: 'settings',
    items: [
      { label: 'Users', to: '/settings/users', icon: UserCog, module: 'users' },
      { label: 'Roles & Permissions', to: '/settings/roles', icon: ShieldCheck, module: 'settings' },
      { label: 'Mandatory Fields', to: '/settings/mandatory-fields', icon: ListChecksIcon, module: 'settings' },
      { label: 'Tax Settings', to: '/settings/tax', icon: PercentIcon, module: 'settings' },
      { label: 'Invoice Settings', to: '/settings/invoice', icon: FileCog, module: 'settings' },
      { label: 'System Settings', to: '/settings/system', icon: SettingsIcon, module: 'settings' },
      { label: 'Database Backup', to: '/settings/database', icon: DatabaseZap, module: 'settings' },
    ],
  },
  {
    label: null,
    items: [
      { label: 'Edit Requests', to: '/edit-requests', icon: GitPullRequestArrow, module: 'dashboard' },
      { label: 'Audit Log', to: '/audit-log', icon: BarChart3, module: 'audit' },
    ],
  },
];

export default NAV_SECTIONS;

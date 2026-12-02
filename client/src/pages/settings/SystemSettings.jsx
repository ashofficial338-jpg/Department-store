import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Save } from 'lucide-react';
import { PageHeader, Button, Input, Textarea } from '../../components/ui/index.js';
import { settingsService } from '../../services/index.js';
import { useShopBrand } from '../../context/ShopBrandContext.jsx';

export function SystemSettings() {
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const { refresh: refreshBrand } = useShopBrand();

  useEffect(() => { settingsService.get().then((r) => setForm(r.data)); }, []);

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await settingsService.update(form);
      setForm(res.data);
      // New Shop Name / Short Name shows across the app (sidebar, receipts, tab title) straight away.
      await refreshBrand();
      toast.success('Settings updated.');
    } catch (err) { toast.error(err.message); } finally { setSaving(false); }
  }

  if (!form) return null;

  return (
    <div>
      <PageHeader title="System Settings" crumbs={[{ label: 'Settings', to: '/settings/system' }, { label: 'System Settings' }]}
        actions={<Button icon={Save} form="settings-form" type="submit" loading={saving}>Save Changes</Button>} />

      <form id="settings-form" onSubmit={handleSave} className="surface-card rounded-xl2 shadow-premium p-6 max-w-2xl space-y-5">
        <h3 className="font-display text-base font-semibold">Company Information</h3>
        <div className="grid grid-cols-1 sm:grid-cols-[2fr_1fr] gap-4">
          <Input label="Shop Name" required value={form.companyName || ''} onChange={(e) => setForm((s) => ({ ...s, companyName: e.target.value }))}
            hint="Shown on every invoice, receipt, PDF, report and screen." />
          <Input label="Short Name" maxLength={20} value={form.shortName || ''} placeholder={form.companyName || ''}
            onChange={(e) => setForm((s) => ({ ...s, shortName: e.target.value }))} hint="Browser tab and logo badges. Blank = Shop Name." />
        </div>
        <Textarea label="Address" value={form.address} onChange={(e) => setForm((s) => ({ ...s, address: e.target.value }))} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input label="Phone" value={form.phone || ''} onChange={(e) => setForm((s) => ({ ...s, phone: e.target.value }))} hint="Printed on invoices and documents." />
          <Input label="Email" type="email" value={form.email || ''} onChange={(e) => setForm((s) => ({ ...s, email: e.target.value }))} />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Input label="GSTIN" value={form.gstin} onChange={(e) => setForm((s) => ({ ...s, gstin: e.target.value }))} />
          <Input label="PAN" value={form.pan} onChange={(e) => setForm((s) => ({ ...s, pan: e.target.value }))} />
        </div>
        <div>
          <span className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>Company logo (printed on Purchase Order / Invoice / Return PDFs)</span>
          <div className="flex items-center gap-3">
            {form.logo ? <img src={form.logo} alt="Company logo" className="h-14 w-14 object-contain rounded border" style={{ borderColor: 'var(--border-subtle)' }} /> : <div className="h-14 w-14 rounded border flex items-center justify-center text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>None</div>}
            <label className="px-3 h-9 inline-flex items-center rounded-lg border text-sm cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
              Choose PNG / JPG
              <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                if (file.size > 500 * 1024) { toast.error('The logo must be 500 KB or smaller.'); return; }
                const reader = new FileReader();
                reader.onload = () => setForm((s) => ({ ...s, logo: String(reader.result) }));
                reader.readAsDataURL(file);
              }} />
            </label>
            {form.logo && <button type="button" className="text-xs underline" onClick={() => setForm((s) => ({ ...s, logo: '' }))}>Remove</button>}
          </div>
        </div>

        <h3 className="font-display text-base font-semibold pt-2">Regional Settings</h3>
        <div className="grid grid-cols-2 gap-4">
          <Input label="Currency Code" value={form.currency} onChange={(e) => setForm((s) => ({ ...s, currency: e.target.value }))} />
          <Input label="Currency Symbol" value={form.currencySymbol} onChange={(e) => setForm((s) => ({ ...s, currencySymbol: e.target.value }))} />
        </div>
        <Input
          label="Financial Year Start Month (1-12, default 4 = April)" type="number" min={1} max={12}
          value={form.financialYearStartMonth} onChange={(e) => setForm((s) => ({ ...s, financialYearStartMonth: Number(e.target.value) }))}
        />
        <Input
          label="Default Low Stock Threshold" type="number"
          value={form.lowStockThresholdDefault} onChange={(e) => setForm((s) => ({ ...s, lowStockThresholdDefault: Number(e.target.value) }))}
        />
      </form>
    </div>
  );
}

export default SystemSettings;

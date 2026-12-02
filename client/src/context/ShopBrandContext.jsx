import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { settingsService } from '../services/index.js';

// Shop Name and Short Name come from Settings > System Settings (one place). Every screen, receipt and print reads
// them from here, so saving Settings updates the whole app at once - no reload or restart.
const CACHE_KEY = 'shopBrand';

function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || null; } catch { return null; }
}
function writeCache(brand) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(brand)); } catch { /* storage unavailable: fine */ }
}

// Up to two letters for logo badges: "AM" from "ARKA MART", "AM" from a short name "AM".
export function monogram(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  if (/^\S{1,2}$/.test(t)) return t.toUpperCase();
  return t.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
}

const ShopBrandContext = createContext({ shopName: '', shortName: '', monogram: '', refresh: () => {} });

export function ShopBrandProvider({ children }) {
  // Last known name shows instantly on reload; the server's current value replaces it a moment later.
  const [brand, setBrand] = useState(() => readCache() || { shopName: '', shortName: '' });

  const refresh = useCallback(() => settingsService.brand()
    .then((r) => {
      const next = { shopName: r.data.shopName || '', shortName: r.data.shortName || r.data.shopName || '' };
      setBrand(next);
      writeCache(next);
    })
    .catch(() => { /* offline or server busy: keep the last known name */ }), []);

  useEffect(() => {
    refresh();
    // Another user may rename the shop: pick it up whenever this tab comes back into view.
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  useEffect(() => {
    if (brand.shortName || brand.shopName) document.title = brand.shortName || brand.shopName;
  }, [brand]);

  const value = useMemo(() => ({ ...brand, monogram: monogram(brand.shortName || brand.shopName), refresh }), [brand, refresh]);
  return <ShopBrandContext.Provider value={value}>{children}</ShopBrandContext.Provider>;
}

export const useShopBrand = () => useContext(ShopBrandContext);

export default ShopBrandContext;

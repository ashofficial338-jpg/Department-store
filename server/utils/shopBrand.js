import Settings from '../models/Settings.js';

// The shop's name lives only in Settings (Settings > System Settings). Every invoice, PDF, report and screen reads it
// from here at the moment it is produced, so a change shows up everywhere straight away, on old and new documents alike.

// Fallback for a database that has no settings yet: the model's own default, never a second copy of the name.
const DEFAULT_SHOP_NAME = Settings.schema.path('companyName').defaultValue;

// Up to two letters for a logo badge: "AM" from "ARKA MART", "AM" from short name "AM".
export function monogram(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  if (/^\S{1,2}$/.test(t)) return t.toUpperCase();
  return t.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
}

// { name, shortName } from a settings document; Short Name falls back to the Shop Name when it is blank.
export function shopBrand(settings) {
  const name = String(settings?.companyName || '').trim() || DEFAULT_SHOP_NAME;
  const shortName = String(settings?.shortName || '').trim() || name;
  return { name, shortName };
}

export async function getShopBrand() {
  return shopBrand(await Settings.findOne().select('companyName shortName').lean());
}

export default { shopBrand, getShopBrand, monogram };

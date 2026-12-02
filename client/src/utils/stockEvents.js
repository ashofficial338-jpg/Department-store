// "Stock changed" signal. Every successful change that can move stock (bill, purchase, return, stock entry, upload,
// adjustment, DC ...) is announced here, in this tab and in the user's other open tabs, so the Low Stock,
// Expiry Management, Stock Overview and Stock Reports screens reload straight away.
const EVENT = 'aurelia:stock-changed';
const STOCK_PATHS = /^\/?(sales|purchases|inventory|stock-upload|excel-import|dc|products|extra-purchases)(\/|$)/;
let channel = null;
try { channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('aurelia-stock') : null; } catch { channel = null; }

export function isStockChange(config) {
  const method = String(config?.method || 'get').toLowerCase();
  if (!['post', 'put', 'patch', 'delete'].includes(method)) return false;
  return STOCK_PATHS.test(String(config?.url || '').replace(/^https?:\/\/[^/]+/, '').replace(/^\/api/, ''));
}

export function announceStockChange() {
  window.dispatchEvent(new Event(EVENT));
  try { channel?.postMessage(Date.now()); } catch { /* other tabs simply refresh on their own timer */ }
}

// Calls `fn` whenever stock changes (here or in another tab). Returns an unsubscribe function.
export function onStockChange(fn) {
  const handler = () => fn();
  window.addEventListener(EVENT, handler);
  channel?.addEventListener('message', handler);
  return () => {
    window.removeEventListener(EVENT, handler);
    channel?.removeEventListener('message', handler);
  };
}

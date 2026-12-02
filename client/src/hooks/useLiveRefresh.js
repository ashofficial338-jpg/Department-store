import { useEffect, useRef } from 'react';
import { onStockChange } from '../utils/stockEvents.js';

// Keeps a stock screen current without a manual reload: re-runs `load` when stock changes anywhere in the app (this
// tab or another), when the tab comes back into view, and every `interval` ms while it is visible.
export function useLiveRefresh(load, interval = 30000) {
  const ref = useRef(load);
  ref.current = load;
  useEffect(() => {
    let timer = null;
    const run = () => { if (document.visibilityState === 'visible') ref.current?.({ silent: true }); };
    const off = onStockChange(run);
    const onVisible = () => { if (document.visibilityState === 'visible') run(); };
    document.addEventListener('visibilitychange', onVisible);
    if (interval) timer = setInterval(run, interval);
    return () => { off(); document.removeEventListener('visibilitychange', onVisible); if (timer) clearInterval(timer); };
  }, [interval]);
}

export default useLiveRefresh;

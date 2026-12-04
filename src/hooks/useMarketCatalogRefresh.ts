import { useEffect } from 'react';

// Refresh both complete catalogs while a signed-in client is using the app.
// Server leases share the minute window with cron and other browsers.
export const useMarketCatalogRefresh = (
  enabled: boolean,
  refreshCfd: () => Promise<void>,
  refreshCrypto: () => Promise<void>,
) => {
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      if (document.hidden || !navigator.onLine) return;
      void Promise.allSettled([refreshCfd(), refreshCrypto()]);
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('online', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', refresh);
    };
  }, [enabled, refreshCfd, refreshCrypto]);
};

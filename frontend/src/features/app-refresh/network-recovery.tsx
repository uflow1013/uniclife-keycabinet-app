import { addNetworkStateListener, getNetworkStateAsync } from 'expo-network';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useApp } from '@/app-state';

const OFFLINE_RETRY_INTERVAL_MS = 5_000;

function isAppActive() {
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
}

export function NetworkRecovery() {
  const { actions, state } = useApp();
  const { hydrated, online, offlineMode, offlineRetryPending, sessionStatus } = state;

  useEffect(() => {
    if (!hydrated || offlineMode) return;
    let disposed = false;
    let recovering = false;
    const recover = async () => {
      if (disposed || recovering || !isAppActive()) return;
      if (sessionStatus !== 'authenticated' && online) return;
      recovering = true;
      try {
        // Recovery still needs to work after the network permission prompt, which
        // can clear without a physical connectivity event.
        const network = await getNetworkStateAsync().catch(() => undefined);
        if (disposed || !isAppActive() || network?.isConnected === false || network?.isInternetReachable === false) return;
        if (sessionStatus === 'authenticated') await actions.refreshIfStale();
        else await actions.hydrate();
      } catch {
        // The request layer retains the offline/error state for the next retry.
      } finally {
        recovering = false;
      }
    };

    const networkSubscription = addNetworkStateListener((network) => {
      if (disposed) return;
      if (network.isConnected === false || network.isInternetReachable === false) {
        if (online) void actions.setOnline({ online: false }).catch(() => undefined);
        return;
      }
      if (network.isConnected && (!online || offlineRetryPending)) void recover();
    });
    const appSubscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && !online) void recover();
    });
    const shouldRetry = !online || offlineRetryPending;
    const timer = shouldRetry ? setInterval(() => void recover(), OFFLINE_RETRY_INTERVAL_MS) : undefined;

    return () => {
      disposed = true;
      networkSubscription.remove();
      appSubscription.remove();
      if (timer) clearInterval(timer);
    };
  }, [actions, hydrated, online, offlineMode, offlineRetryPending, sessionStatus]);

  return null;
}

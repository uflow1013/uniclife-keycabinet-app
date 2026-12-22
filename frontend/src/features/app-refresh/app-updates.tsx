import { requireOptionalNativeModule } from 'expo';
import Constants from 'expo-constants';
import { addNetworkStateListener, getNetworkStateAsync, type NetworkState } from 'expo-network';
import * as Updates from 'expo-updates';
import {
  createContext, type PropsWithChildren, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
} from 'react';
import { AppState, Platform } from 'react-native';

import { useApp, type AppState as WorkspaceState } from '@/app-state';
import { recordLaunch, type UpdateEntry } from './update-history';

const foregroundInterval = 6 * 60 * 60 * 1000;
const retryInterval = 5 * 60 * 1000;
const supported = (Platform.OS === 'ios' || Platform.OS === 'android') &&
  Updates.isEnabled && (Updates.channel === 'production' || Updates.channel === 'preview');

// Do not require a new native module in existing installations.
const installed = supported ? requireOptionalNativeModule<{
  nativeApplicationVersion?: string;
  nativeBuildVersion?: string;
}>('ExpoApplication') : null;
export const appVersion = installed?.nativeApplicationVersion || Updates.runtimeVersion || Constants.expoConfig?.version;
export const buildVersion = installed?.nativeBuildVersion || Constants.platform?.ios?.buildNumber || undefined;

type Phase = 'idle' | 'checking' | 'downloading' | 'current' | 'ready' | 'failed' | 'restarting' | 'restartFailed';
type UpdateState = {
  status: Phase | 'unavailable' | 'offline';
  history: UpdateEntry[];
  lastChecked?: Date;
  check: () => void;
  restart: () => void;
};

export function hasUnfinishedChanges(state: WorkspaceState) {
  return state.workspaceRefreshing || state.offlineSyncStatus === 'syncing' ||
    state.offlinePendingCount > 0 || state.offlineConflictCount > 0;
}

const UpdateContext = createContext<UpdateState>({
  status: 'unavailable', history: [], check: () => {}, restart: () => {},
});
export const useAppUpdates = () => useContext(UpdateContext);

export function AppUpdatesProvider({ children }: PropsWithChildren) {
  return supported ? <NativeUpdates>{children}</NativeUpdates> : children;
}

function NativeUpdates({ children }: PropsWithChildren) {
  const { state, activity } = useApp();
  const native = Updates.useUpdates();
  const [history, setHistory] = useState<UpdateEntry[]>([]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [lastChecked, setLastChecked] = useState<Date>();
  const [connected, setConnected] = useState(true);
  const running = useRef(false);
  const lastAttempt = useRef(0);
  const { hydrated, offlineMode } = state;
  const offline = !connected || offlineMode;
  const offlineRef = useRef(offline);
  useLayoutEffect(() => { offlineRef.current = offline; }, [offline]);

  const pending = native.isUpdatePending || phase === 'ready' || phase === 'restartFailed';
  const nativeBusy = native.isStartupProcedureRunning || native.isChecking || native.isDownloading || native.isRestarting;

  useEffect(() => {
    lastAttempt.current = Date.now(); // Native ON_LOAD owns the cold-start check.
    if (!Updates.updateId || !appVersion) return;
    let alive = true;
    void recordLaunch({
      id: Updates.updateId, embedded: Updates.isEmbeddedLaunch, version: appVersion,
      build: buildVersion, startedAt: Date.now(),
    }).then((entries) => { if (alive) setHistory(entries); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let received = false;
    const update = (network: NetworkState) => {
      received = true;
      // Android can report an unvalidated network while the update host is reachable.
      setConnected(network.isConnected !== false);
    };
    const subscription = addNetworkStateListener(update);
    void getNetworkStateAsync().then((network) => {
      if (!received) update(network);
    }).catch(() => undefined);
    return () => { received = true; subscription.remove(); };
  }, []);

  const check = useCallback(async () => {
    if (running.current || !hydrated || offline || nativeBusy || pending) return;
    running.current = true;
    lastAttempt.current = Date.now();
    setPhase('checking');
    try {
      const result = await Updates.checkForUpdateAsync();
      setLastChecked(new Date());
      if (!result.isAvailable && !result.isRollBackToEmbedded) {
        setPhase(result.reason === Updates.UpdateCheckResultNotAvailableReason.UPDATE_PREVIOUSLY_FAILED
          ? 'failed' : 'current');
        return;
      }
      // Offline mode or connectivity may have changed while the manifest was in flight.
      if (offlineRef.current) {
        setPhase('idle');
        return;
      }
      setPhase('downloading');
      const download = await Updates.fetchUpdateAsync();
      setPhase(download.isNew || download.isRollBackToEmbedded ? 'ready' : 'failed');
    } catch {
      setPhase('failed');
    } finally {
      running.current = false;
    }
  }, [hydrated, nativeBusy, offline, pending]);

  // A failed cold start while offline should retry on the first reconnection.
  // Later connection changes are throttled, including quick background/foreground pairs.
  const reconnect = useRef(false);
  const lastReconnect = useRef(0);
  const failed = phase === 'failed' || (phase === 'idle' && (native.checkError || native.downloadError));
  useEffect(() => {
    if (offline) reconnect.current = true;
    if (offline || !hydrated || nativeBusy || pending) return;
    const onActive = () => {
      const now = Date.now();
      if (reconnect.current) {
        reconnect.current = false;
        if (now - lastReconnect.current >= retryInterval) {
          lastReconnect.current = now;
          void check();
          return;
        }
      }
      if (now - lastAttempt.current >= (failed ? retryInterval : foregroundInterval)) void check();
    };
    if (reconnect.current && AppState.currentState === 'active') onActive();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') onActive();
    });
    return () => subscription.remove();
  }, [check, failed, hydrated, nativeBusy, offline, pending]);

  const restart = async () => {
    if (!pending || running.current || nativeBusy || activity.isBusy() ||
      AppState.currentState !== 'active' || !hydrated || state.sessionStatus !== 'authenticated' ||
      hasUnfinishedChanges(state)) return;
    running.current = true;
    setPhase('restarting');
    try {
      await Updates.reloadAsync();
    } catch {
      running.current = false;
      setPhase('restartFailed');
    }
  };

  const status = (): UpdateState['status'] => {
    if (native.isRestarting || phase === 'restarting') return 'restarting';
    if (native.isDownloading || phase === 'downloading') return 'downloading';
    if (nativeBusy || phase === 'checking') return 'checking';
    if (pending) return phase === 'restartFailed' ? 'restartFailed' : 'ready';
    if (offline) return 'offline';
    if (failed) return 'failed';
    if (phase === 'idle' && native.lastCheckForUpdateTimeSinceRestart && !native.isUpdateAvailable) return 'current';
    return phase;
  };
  return (
    <UpdateContext.Provider value={{
      status: status(), check, restart, history,
      lastChecked: lastChecked ?? native.lastCheckForUpdateTimeSinceRestart,
    }}>
      {children}
    </UpdateContext.Provider>
  );
}

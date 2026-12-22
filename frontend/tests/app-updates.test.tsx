import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import * as Updates from 'expo-updates';
import { AppState, type AppStateStatus } from 'react-native';

import AppUpdatesRoute from '@/app/(details)/account/updates';
import { useActionActivity } from '@/app-state/action-activity';
import type { AppActions } from '@/app-state/types';
import { AppUpdatesProvider } from '@/features/app-refresh/app-updates';
import { recordLaunch } from '@/features/app-refresh/update-history';

const originalAppState = AppState.currentState;
const initialState = {
  hydrated: true, sessionStatus: 'authenticated', offlineMode: false,
  offlineSyncStatus: 'idle', offlinePendingCount: 0, offlineConflictCount: 0, workspaceRefreshing: false,
};
let mockState = { ...initialState };
let mockNative: Partial<Updates.UseUpdatesReturnType> = {};
let mockBusy = false;
let mockNetwork: (network: { isConnected: boolean; isInternetReachable?: boolean }) => void;
let onAppState: (state: AppStateStatus) => void;

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo', () => ({
  requireOptionalNativeModule: () => ({ nativeApplicationVersion: '1.1.2', nativeBuildVersion: '18' }),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-constants', () => ({ expoConfig: { version: 'wrong' } }));
jest.mock('expo-router', () => ({ useRouter: () => ({}) }));
jest.mock('expo-network', () => ({
  addNetworkStateListener: (fn: typeof mockNetwork) => {
    mockNetwork = fn;
    return { remove: jest.fn() };
  },
  getNetworkStateAsync: async () => ({ isConnected: true }),
}));
jest.mock('expo-updates', () => ({
  channel: 'production', isEnabled: true, updateId: 'current-update', isEmbeddedLaunch: true,
  checkForUpdateAsync: jest.fn(), fetchUpdateAsync: jest.fn(), reloadAsync: jest.fn(),
  UpdateCheckResultNotAvailableReason: { UPDATE_PREVIOUSLY_FAILED: 'previouslyFailed' },
  useUpdates: () => mockNative,
}));
jest.mock('@/app-state', () => ({
  useApp: () => ({
    state: mockState, activity: { isBusy: () => mockBusy, subscribe: () => () => {} },
  }),
}));
jest.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key, formatDateTime: (value: Date) => value.toISOString() }),
}));
jest.mock('@/components/ui/app-icon', () => ({ AppIcon: () => null }));
jest.mock('@/components/ui/app-refresh-control', () => ({ useAppRefreshControl: () => undefined }));
jest.mock('@/components/ui/safe-area-view', () => ({ SafeAreaView: jest.requireActual('react-native').View }));
jest.mock('@/styles/theme', () => ({ useAppTheme: () => ({}) }));

const check = Updates.checkForUpdateAsync as jest.Mock;
const fetchUpdate = Updates.fetchUpdateAsync as jest.Mock;
const reload = Updates.reloadAsync as jest.Mock;
const view = () => <AppUpdatesProvider><AppUpdatesRoute /></AppUpdatesProvider>;

beforeEach(async () => {
  jest.useFakeTimers();
  mockState = { ...initialState };
  mockNative = {};
  mockBusy = false;
  await AsyncStorage.clear();
  check.mockReset().mockResolvedValue({ isAvailable: false });
  fetchUpdate.mockReset().mockResolvedValue({ isNew: true });
  reload.mockReset().mockResolvedValue(undefined);
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    onAppState = listener;
    return { remove: jest.fn() };
  });
});

afterEach(() => {
  AppState.currentState = originalAppState;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('shows the native version, avoids racing ON_LOAD, and applies only on an explicit press', async () => {
  mockNative.isStartupProcedureRunning = true;
  const screen = await render(view());
  expect(screen.getByText(/1\.1\.2/)).toBeTruthy();
  expect(screen.getByText(/ota.build 18/)).toBeTruthy();
  expect(screen.getByText('current-update')).toBeTruthy();
  expect(screen.getByText('ota.checking')).toBeTruthy();
  expect(check).not.toHaveBeenCalled();
  mockNative = { isUpdatePending: true };
  await screen.rerender(view());
  expect(screen.getByText('ota.ready')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('ota.apply'));
  expect(reload).toHaveBeenCalledTimes(1);
});

it('handles no update, a failed download, retry, and a failed restart without losing the pending update', async () => {
  const screen = await render(view());
  const pressCheck = () => fireEvent.press(screen.getByText('ota.check'));
  await pressCheck();
  expect(screen.getByText('ota.current')).toBeTruthy();
  expect(fetchUpdate).not.toHaveBeenCalled();
  check.mockResolvedValue({ isAvailable: true });
  fetchUpdate.mockRejectedValueOnce(new Error('offline'));
  await pressCheck();
  expect(screen.getByText('ota.failed')).toBeTruthy();
  await pressCheck();
  expect(screen.getByText('ota.ready')).toBeTruthy();
  reload.mockRejectedValueOnce(new Error('unavailable'));
  await fireEvent.press(screen.getByText('ota.apply'));
  expect(screen.getByText('ota.restartFailed')).toBeTruthy();
  await fireEvent.press(screen.getByText('ota.apply'));
  expect(reload).toHaveBeenCalledTimes(2);
});

it('fetches a rollback directive even when isAvailable is false', async () => {
  check.mockResolvedValue({ isAvailable: false, isRollBackToEmbedded: true });
  fetchUpdate.mockResolvedValue({ isNew: false, isRollBackToEmbedded: true });
  const screen = await render(view());
  await fireEvent.press(screen.getByText('ota.check'));
  expect(fetchUpdate).toHaveBeenCalledTimes(1);
  expect(screen.getByText('ota.ready')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});

it('throttles foreground checks and prevents parallel manual checks while downloading', async () => {
  let finish!: (value: unknown) => void;
  check.mockResolvedValue({ isAvailable: true });
  fetchUpdate.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const screen = await render(view());
  await act(async () => onAppState('active'));
  expect(check).not.toHaveBeenCalled();
  await act(async () => {
    jest.advanceTimersByTime(6 * 60 * 60 * 1000);
    onAppState('active');
    onAppState('active');
  });
  await fireEvent.press(screen.getByText('ota.downloading'));
  expect(check).toHaveBeenCalledTimes(1);
  await act(async () => finish({ isNew: true }));
  expect(screen.getByText('ota.ready')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});

it.each(['manual', 'network'])('defers the download if %s offline mode starts during a check', async (source) => {
  let finish!: (value: unknown) => void;
  check.mockResolvedValue({ isAvailable: true });
  check.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const screen = await render(view());
  await act(async () => {
    jest.advanceTimersByTime(6 * 60 * 60 * 1000);
    onAppState('active');
  });
  expect(check).toHaveBeenCalledTimes(1);
  const setOffline = async (offline: boolean) => {
    if (source === 'network') {
      await act(async () => mockNetwork({ isConnected: !offline }));
    } else {
      mockState.offlineMode = offline;
      await screen.rerender(view());
    }
  };
  await setOffline(true);
  await act(async () => finish({ isAvailable: true }));
  expect(fetchUpdate).not.toHaveBeenCalled();
  expect(screen.getByText('ota.offline')).toBeTruthy();

  await setOffline(false);
  expect(check).toHaveBeenCalledTimes(2);
  expect(fetchUpdate).toHaveBeenCalledTimes(1);
  expect(screen.getByText('ota.ready')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});

it('allows a real check on a connected but unvalidated network', async () => {
  const screen = await render(view());
  await act(async () => mockNetwork({ isConnected: true, isInternetReachable: false }));
  await fireEvent.press(screen.getByText('ota.check'));
  expect(check).toHaveBeenCalledTimes(1);
  expect(screen.getByText('ota.current')).toBeTruthy();
});

it('recovers after lost connectivity, respects offline mode, and throttles network flapping', async () => {
  mockState.offlineMode = true;
  const screen = await render(view());
  await fireEvent.press(screen.getByText('ota.check'));
  expect(screen.getByText('ota.offline')).toBeTruthy();
  await act(async () => mockNetwork({ isConnected: false }));
  mockState.offlineMode = false;
  await screen.rerender(view());
  expect(check).not.toHaveBeenCalled();
  await act(async () => mockNetwork({ isConnected: true }));
  expect(check).toHaveBeenCalledTimes(1);
  await act(async () => mockNetwork({ isConnected: false }));
  await act(async () => mockNetwork({ isConnected: true }));
  expect(check).toHaveBeenCalledTimes(1);
});

it.each([
  { offlinePendingCount: 1 }, { offlineConflictCount: 1 }, { workspaceRefreshing: true },
  { offlineSyncStatus: 'syncing' },
])('defers manual restart during %o or a pending action', async (state) => {
  mockState = { ...initialState, ...state };
  mockNative.isUpdatePending = true;
  const screen = await render(view());
  await fireEvent.press(screen.getByText('ota.apply'));
  expect(screen.getByText('ota.busy')).toBeTruthy();
  mockState = { ...initialState };
  mockBusy = true;
  await screen.rerender(view());
  await fireEvent.press(screen.getByText('ota.apply'));
  expect(reload).not.toHaveBeenCalled();
  mockBusy = false;
  await screen.rerender(view());
  await fireEvent.press(screen.getByText('ota.apply'));
  expect(reload).toHaveBeenCalledTimes(1);
});

it('tracks overlapping actions through success and failure even after leaving the original route', async () => {
  let resolve!: () => void;
  const checkout = new Promise<void>((done) => { resolve = done; });
  const actions = { checkOutKey: () => checkout, refresh: async () => { throw new Error('offline'); } };
  const { result } = await renderHook(() => useActionActivity(actions as unknown as AppActions));
  const { trackedActions, activity } = result.current;
  const changed = jest.fn();
  const stop = activity.subscribe(changed);
  const original = trackedActions.checkOutKey({ keyId: 'key', borrowerName: 'Test' });
  expect(original).toBe(checkout);
  await expect(trackedActions.refresh()).rejects.toThrow('offline');
  expect(activity.isBusy()).toBe(true);
  resolve();
  await original;
  expect(activity.isBusy()).toBe(false);
  expect(changed).toHaveBeenCalledTimes(2);
  stop();
});

it('keeps five actually launched versions and preserves a return to the original bundle', async () => {
  const entry = { version: '1.1.2', build: '18', embedded: false, startedAt: 1 };
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'e']) await recordLaunch({ ...entry, id });
  const history = await recordLaunch({ ...entry, id: 'e', startedAt: 2 });
  expect(history.map(({ id }) => id)).toEqual(['e', 'f', 'e', 'd', 'c']);
  expect(history[0].startedAt).toBe(1);
});

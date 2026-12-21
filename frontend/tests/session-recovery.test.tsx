import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CabinetSummary, CurrentUserAccount } from '@uniclife/shared';
import { Pressable, Text } from 'react-native';

import { ApiError } from '../src/api/client';
import {
  loadOfflineMode,
  loadOfflineOutbox,
  saveOfflineOutbox,
  saveOfflineWorkspaceSnapshot,
  type OfflineOperation,
  type OfflineWorkspaceSnapshot,
} from '../src/api/offline-storage';
import { AppProvider, useApp } from '../src/app-state/provider';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('@/api/client', () => {
  class MockApiError extends Error {
    readonly code: string;
    readonly status: number;

    constructor(mockStatus: number, mockCode: string, message: string) {
      super(message);
      this.code = mockCode;
      this.status = mockStatus;
    }
  }

  return {
    ApiError: MockApiError,
    isApiError: (error: unknown) => error instanceof MockApiError,
    isNetworkApiError: (error: unknown) =>
      error instanceof MockApiError &&
      (error.code === 'OFFLINE' || error.code === 'REQUEST_TIMEOUT'),
  };
});

const mockLoadSessionToken = jest.fn<Promise<string | null>, []>();
const mockClearSessionToken = jest.fn<Promise<void>, []>();
const mockLoadSessionUser = jest.fn();
const mockSaveSessionUser = jest.fn<Promise<void>, [CurrentUserAccount]>();
const mockClearSessionUser = jest.fn<Promise<void>, []>();
const mockSession = jest.fn();
const mockSignIn = jest.fn();
const mockSignOut = jest.fn();
const mockListCabinets = jest.fn();
const mockGetCabinet = jest.fn();
const mockCheckoutKey = jest.fn();
const mockListLoans = jest.fn();
const mockListEvents = jest.fn();
const mockListFeedbackHistory = jest.fn();
const mockRenameCabinet = jest.fn();
const mockUpdateProfile = jest.fn();
const mockLoadLocalProfileAvatar = jest.fn<Promise<string | undefined>, [string]>();
const mockRemoveLocalProfileAvatar = jest.fn<Promise<void>, [string]>();
const mockSaveLocalProfileAvatar = jest.fn<Promise<string>, [string, string]>();

jest.mock('@/api/session-token', () => ({
  clearSessionToken: () => mockClearSessionToken(),
  loadSessionToken: () => mockLoadSessionToken(),
  saveSessionToken: jest.fn(),
}));

jest.mock('@/api/session-user-storage', () => ({
  clearSessionUser: () => mockClearSessionUser(),
  loadSessionUser: () => mockLoadSessionUser(),
  saveSessionUser: (user: CurrentUserAccount) => mockSaveSessionUser(user),
}));

jest.mock('@/api/backend', () => ({
  backendApi: {
    checkoutKey: (...args: unknown[]) => mockCheckoutKey(...args),
    getCabinet: (...args: unknown[]) => mockGetCabinet(...args),
    listCabinets: (...args: unknown[]) => mockListCabinets(...args),
    listEvents: (...args: unknown[]) => mockListEvents(...args),
    listFeedbackHistory: (...args: unknown[]) => mockListFeedbackHistory(...args),
    listLoans: (...args: unknown[]) => mockListLoans(...args),
    renameCabinet: (...args: unknown[]) => mockRenameCabinet(...args),
    session: (...args: unknown[]) => mockSession(...args),
    signIn: (...args: unknown[]) => mockSignIn(...args),
    signOut: (...args: unknown[]) => mockSignOut(...args),
    updateProfile: (...args: unknown[]) => mockUpdateProfile(...args),
  },
}));

jest.mock('@/api/profile-avatar-storage', () => ({
  loadLocalProfileAvatar: (...args: [string]) => mockLoadLocalProfileAvatar(...args),
  removeLocalProfileAvatar: (...args: [string]) => mockRemoveLocalProfileAvatar(...args),
  saveLocalProfileAvatar: (...args: [string, string]) => mockSaveLocalProfileAvatar(...args),
}));

const user: CurrentUserAccount = {
  id: 'user-session-recovery',
  email: 'session.recovery@example.com',
  displayName: 'Session Recovery',
  locale: 'en-US',
  status: 'active',
  loginCount: 1,
  lastLoginAt: '2026-08-24T08:00:00.000Z',
  homeGuidePromptedAt: null,
  createdAt: '2026-08-24T08:00:00.000Z',
};

function pendingRename(id = 'request-pending-rename'): OfflineOperation {
  return {
    id,
    actorUserId: user.id,
    cabinetId: 'cabinet-offline',
    createdAt: '2026-12-14T07:30:00.000Z',
    baseCabinetVersion: 4,
    status: 'pending',
    type: 'rename_cabinet',
    input: { requestId: id, expectedVersion: 4, name: 'Offline cabinet' },
  };
}

function cachedWorkspace(account = user): OfflineWorkspaceSnapshot {
  return {
    currentUserId: account.id,
    currentUser: account,
    syncedAt: '2026-12-14T07:30:00.000Z',
    users: [account],
    cabinets: [{
      id: 'cabinet-offline',
      skuId: 'sku-cached-test',
      deviceUuid: '39d8fab3-fbf5-4d98-8f37-1033c790e657',
      name: 'Offline cabinet',
      location: '',
      timeZone: 'Asia/Shanghai',
      status: 'online',
      lastSyncedAt: '2026-12-14T07:30:00.000Z',
      createdAt: '2026-12-12T08:00:00.000Z',
      version: 5,
    }],
    skus: [],
    qrs: [],
    memberships: [],
    slots: [],
    keys: [],
    loans: [],
    events: [],
    feedbackThreads: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function renderSession({ waitForRefresh = true } = {}) {
  const hook = await renderHook(() => useApp(), { wrapper: AppProvider });
  await waitFor(() => {
    expect(hook.result.current.state.hydrated).toBe(true);
    if (waitForRefresh) expect(hook.result.current.state.workspaceRefreshing).toBe(false);
  });
  return hook;
}

function SessionStateProbe() {
  const { currentUser, state } = useApp();
  return (
    <>
      <Text testID="session-state">
        {`${state.hydrated}:${state.sessionStatus}:${state.online}`}
      </Text>
      <Text testID="avatar-state">{currentUser?.avatarUri ?? 'none'}</Text>
      <Text testID="cabinet-count">{state.cabinets.length}</Text>
      <Text testID="workspace-refreshing">{String(state.workspaceRefreshing)}</Text>
    </>
  );
}

function ProfileUpdateProbe() {
  const { actions, currentUser, state } = useApp();
  return (
    <Pressable
      testID="update-profile"
      onPress={() => actions.updateProfile({
        avatarUri: 'file:///picker-cache/avatar.png',
        displayName: 'Local Avatar',
        expectedVersion: state.version,
      })}>
      <Text>{currentUser?.avatarUri ?? 'none'}</Text>
    </Pressable>
  );
}

function RefreshProbe() {
  const { actions } = useApp();
  return (
    <Pressable
      testID="refresh-workspace"
      onPress={() => actions.refresh().catch(() => undefined)}>
      <Text>Refresh workspace</Text>
    </Pressable>
  );
}

describe('persisted session recovery', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockLoadSessionToken.mockResolvedValue('persisted-session-token');
    mockClearSessionToken.mockResolvedValue();
    mockLoadSessionUser.mockResolvedValue(user);
    mockSaveSessionUser.mockResolvedValue();
    mockClearSessionUser.mockResolvedValue();
    mockSignOut.mockResolvedValue(undefined);
    mockListCabinets.mockResolvedValue([]);
    mockListLoans.mockResolvedValue({ items: [] });
    mockListEvents.mockResolvedValue({ items: [], actors: [] });
    mockListFeedbackHistory.mockResolvedValue({ items: [] });
    mockRenameCabinet.mockResolvedValue(undefined);
    mockLoadLocalProfileAvatar.mockResolvedValue(undefined);
    mockRemoveLocalProfileAvatar.mockResolvedValue();
    mockSaveLocalProfileAvatar.mockResolvedValue(
      'file:///documents/profile-avatars/user-session-recovery.jpg',
    );
    mockUpdateProfile.mockResolvedValue({ ...user, displayName: 'Local Avatar' });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps the stored token but finishes hydration when session restore times out', async () => {
    mockSession.mockRejectedValue(new ApiError(0, 'REQUEST_TIMEOUT', 'Request timed out'));

    const screen = await render(
      <AppProvider>
        <SessionStateProbe />
      </AppProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-state').props.children).toBe('true:authenticated:false');
    });
    expect(mockSession).toHaveBeenCalledWith('persisted-session-token', 4_000);
    expect(mockClearSessionToken).not.toHaveBeenCalled();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(25_000);
    });

    expect(mockSession).toHaveBeenCalledTimes(1);
    expect(mockClearSessionToken).not.toHaveBeenCalled();
    expect(screen.getByTestId('avatar-state').props.children).toBe('none');
  });

  it('clears a persisted token only after the backend rejects the session', async () => {
    mockSession.mockRejectedValue(
      new ApiError(401, 'SESSION_EXPIRED', 'Session expired'),
    );

    const screen = await render(
      <AppProvider>
        <SessionStateProbe />
      </AppProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-state').props.children).toBe('true:anonymous:true');
    });
    expect(mockClearSessionToken).toHaveBeenCalledTimes(1);
    expect(mockClearSessionUser).toHaveBeenCalledTimes(1);
  });

  it('renders the cached workspace while session validation and workspace refresh are still pending', async () => {
    const session = deferred<{ user: CurrentUserAccount }>();
    const remoteCabinets = deferred<CabinetSummary[]>();
    mockSession.mockReturnValueOnce(session.promise);
    mockListCabinets.mockReturnValueOnce(remoteCabinets.promise);
    const cached = cachedWorkspace();
    await saveOfflineWorkspaceSnapshot(user.id, cached);
    await saveOfflineOutbox(user.id, [pendingRename()]);

    const { result } = await renderSession({ waitForRefresh: false });
    expect(result.current.state).toMatchObject({
      online: true,
      sessionStatus: 'authenticated',
      workspaceRefreshing: true,
      cabinets: cached.cabinets,
      offlinePendingCount: 1,
    });
    expect(mockListCabinets).not.toHaveBeenCalled();
    expect(mockRenameCabinet).not.toHaveBeenCalled();
    const focusRefresh = result.current.actions.refreshIfStale();

    await act(async () => { session.resolve({ user }); });
    await waitFor(() => expect(mockListCabinets).toHaveBeenCalledTimes(1));
    expect(mockRenameCabinet).toHaveBeenCalledTimes(1);
    expect(result.current.state).toMatchObject({
      workspaceRefreshing: true,
      cabinets: cached.cabinets,
    });

    await act(async () => {
      remoteCabinets.resolve([]);
      await focusRefresh;
    });
    expect(result.current.state).toMatchObject({ online: true, workspaceRefreshing: false, cabinets: [] });
    expect(mockSession).toHaveBeenCalledTimes(1);
    expect(mockListCabinets).toHaveBeenCalledTimes(1);
  });

  it('opens Home immediately for a known account before its first workspace response', async () => {
    const session = deferred<{ user: CurrentUserAccount }>();
    const remoteCabinets = deferred<CabinetSummary[]>();
    mockSession.mockReturnValueOnce(session.promise);
    mockListCabinets.mockReturnValueOnce(remoteCabinets.promise);

    const { result } = await renderSession({ waitForRefresh: false });
    await waitFor(() => expect(mockSession).toHaveBeenCalledTimes(1));
    expect(result.current.state).toMatchObject({
      hydrated: true,
      sessionStatus: 'authenticated',
      offlineSnapshotAt: null,
      workspaceRefreshing: true,
      cabinets: [],
    });

    await act(async () => { session.resolve({ user }); });
    await waitFor(() => expect(mockListCabinets).toHaveBeenCalledTimes(1));
    expect(result.current.state).toMatchObject({ hydrated: true, workspaceRefreshing: true });

    await act(async () => { remoteCabinets.resolve([]); });
    await waitFor(() => expect(result.current.state.workspaceRefreshing).toBe(false));
    expect(result.current.state.offlineSnapshotAt).not.toBeNull();
    expect(result.current.state.sessionStatus).toBe('authenticated');
  });

  it('retains the visible same-account snapshot after a transport timeout', async () => {
    const remoteCabinets = deferred<CabinetSummary[]>();
    mockSession.mockResolvedValue({ user });
    mockListCabinets.mockReturnValueOnce(remoteCabinets.promise);
    const cached = cachedWorkspace();
    await saveOfflineWorkspaceSnapshot(user.id, cached);
    const { result } = await renderSession({ waitForRefresh: false });
    await waitFor(() => expect(mockListCabinets).toHaveBeenCalledTimes(1));

    await act(async () => {
      remoteCabinets.reject(new ApiError(0, 'REQUEST_TIMEOUT', 'Workspace request timed out'));
    });
    await waitFor(() => expect(result.current.state.workspaceRefreshing).toBe(false));
    expect(result.current.state).toMatchObject({
      online: false,
      cabinets: cached.cabinets,
      sessionStatus: 'authenticated',
    });
    expect(mockClearSessionToken).not.toHaveBeenCalled();
  });

  it('hides a warm snapshot when the restored token is rejected and preserves its queued changes', async () => {
    const session = deferred<{ user: CurrentUserAccount }>();
    mockSession.mockReturnValueOnce(session.promise);
    await saveOfflineWorkspaceSnapshot(user.id, cachedWorkspace());
    await saveOfflineOutbox(user.id, [pendingRename()]);
    const { result } = await renderSession({ waitForRefresh: false });
    expect(result.current.state.cabinets).toHaveLength(1);

    await act(async () => {
      session.reject(new ApiError(401, 'SESSION_EXPIRED', 'Session expired'));
    });
    await waitFor(() => expect(result.current.state.sessionStatus).toBe('anonymous'));
    expect(result.current.state).toMatchObject({ workspaceRefreshing: false, cabinets: [] });
    expect(mockListCabinets).not.toHaveBeenCalled();
    expect(mockClearSessionToken).toHaveBeenCalledTimes(1);
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([pendingRename()]);
  });

  it('rejects a snapshot whose identity does not match the secure cached account', async () => {
    const session = deferred<{ user: CurrentUserAccount }>();
    const otherUser = { ...user, id: 'user-different-account' };
    mockSession.mockReturnValueOnce(session.promise);
    await saveOfflineWorkspaceSnapshot(user.id, cachedWorkspace(otherUser));

    const { result } = await renderHook(() => useApp(), { wrapper: AppProvider });
    await waitFor(() => expect(mockSession).toHaveBeenCalledTimes(1));
    expect(result.current.state).toMatchObject({
      hydrated: true, currentUserId: user.id, cabinets: [], workspaceRefreshing: true,
    });
    await act(async () => { session.resolve({ user }); });
    await waitFor(() => expect(result.current.state.workspaceRefreshing).toBe(false));
    expect(result.current.state.cabinets).toEqual([]);
  });

  it('shows a returning account workspace only after explicit credential verification', async () => {
    mockLoadSessionToken.mockResolvedValue(null);
    const credentials = deferred<{ user: CurrentUserAccount; session: { token: string } }>();
    const remoteCabinets = deferred<CabinetSummary[]>();
    mockSignIn.mockReturnValueOnce(credentials.promise);
    mockListCabinets.mockReturnValueOnce(remoteCabinets.promise);
    const cached = cachedWorkspace();
    await saveOfflineWorkspaceSnapshot(user.id, cached);
    const { result } = await renderSession();
    const signingIn = result.current.actions.signIn({ email: user.email, password: 'test-password' });
    expect(result.current.state).toMatchObject({ sessionStatus: 'anonymous', cabinets: [] });
    expect(mockListCabinets).not.toHaveBeenCalled();

    await act(async () => {
      credentials.resolve({ user, session: { token: 'verified-session-token' } });
      await signingIn;
    });
    expect(result.current.state).toMatchObject({
      sessionStatus: 'authenticated',
      workspaceRefreshing: true,
      cabinets: cached.cabinets,
    });
    await act(async () => { remoteCabinets.resolve([]); });
    await waitFor(() => expect(result.current.state.workspaceRefreshing).toBe(false));
  });

  it('shows Login while a token without a cached identity is being verified', async () => {
    mockLoadSessionUser.mockResolvedValue(null);
    const session = deferred<{ user: CurrentUserAccount }>();
    const remoteCabinets = deferred<CabinetSummary[]>();
    mockSession.mockReturnValueOnce(session.promise);
    mockListCabinets.mockReturnValueOnce(remoteCabinets.promise);
    const { result } = await renderSession();
    await result.current.actions.hydrate();
    expect(result.current.state).toMatchObject({
      hydrated: true, sessionStatus: 'anonymous', currentUserId: null, workspaceRefreshing: false,
    });
    expect(mockListCabinets).not.toHaveBeenCalled();
    expect(mockSession).toHaveBeenCalledTimes(1);

    await act(async () => { session.resolve({ user }); });
    await waitFor(() => expect(result.current.state.sessionStatus).toBe('authenticated'));
    expect(result.current.state).toMatchObject({
      currentUserId: user.id, workspaceRefreshing: true, offlineSnapshotAt: null,
    });
    await act(async () => { remoteCabinets.resolve([]); });
    await waitFor(() => expect(result.current.state.workspaceRefreshing).toBe(false));
  });

  it('stays on Login when the credential request fails, even if an earlier token verifies late', async () => {
    mockLoadSessionUser.mockResolvedValue(null);
    const previousSession = deferred<{ user: CurrentUserAccount }>();
    mockSession.mockReturnValueOnce(previousSession.promise);
    const failedRequest = new ApiError(0, 'REQUEST_TIMEOUT', 'Sign-in request timed out');
    mockSignIn.mockRejectedValueOnce(failedRequest);
    const { result } = await renderSession();
    await waitFor(() => expect(mockSession).toHaveBeenCalledTimes(1));

    await act(async () => {
      await expect(result.current.actions.signIn({
        email: 'other-session@example.com',
        password: 'test-password',
      })).rejects.toBe(failedRequest);
      previousSession.resolve({ user });
    });
    await result.current.actions.hydrate();
    expect(result.current.state).toMatchObject({
      hydrated: true, sessionStatus: 'anonymous', currentUserId: null, cabinets: [],
    });
    expect(mockListCabinets).not.toHaveBeenCalled();
    expect(mockSession).toHaveBeenCalledTimes(1);
  });

  it('opens Home after verified credentials while the uncached workspace request is pending', async () => {
    mockLoadSessionToken.mockResolvedValue(null);
    mockSignIn.mockResolvedValueOnce({ user, session: { token: 'verified-session-token' } });
    const remoteCabinets = deferred<CabinetSummary[]>();
    mockListCabinets.mockReturnValueOnce(remoteCabinets.promise);
    const { result } = await renderSession();

    await act(async () => {
      await result.current.actions.signIn({ email: user.email, password: 'test-password' });
    });
    expect(result.current.state).toMatchObject({
      currentUserId: user.id,
      sessionStatus: 'authenticated',
      workspaceRefreshing: true,
      offlineSnapshotAt: null,
    });
    await act(async () => { remoteCabinets.resolve([]); });
    await waitFor(() => expect(result.current.state.workspaceRefreshing).toBe(false));
    expect(result.current.state.offlineSnapshotAt).not.toBeNull();
  });

  it('keeps the user signed out when background startup validation completes afterwards', async () => {
    const session = deferred<{ user: CurrentUserAccount }>();
    mockSession.mockReturnValueOnce(session.promise);
    await saveOfflineWorkspaceSnapshot(user.id, cachedWorkspace());
    const { result } = await renderSession({ waitForRefresh: false });
    expect(result.current.state.cabinets).toHaveLength(1);

    await act(async () => {
      await result.current.actions.signOut();
      session.resolve({ user });
    });
    expect(result.current.state).toMatchObject({
      hydrated: true, sessionStatus: 'anonymous', currentUserId: null, cabinets: [],
    });
    expect(mockListCabinets).not.toHaveBeenCalled();
    expect(mockClearSessionToken).toHaveBeenCalledTimes(1);
  });

  it('keeps queued work for the same account when a live session expires', async () => {
    mockSession.mockResolvedValueOnce({ user });
    const screen = await render(
      <AppProvider>
        <SessionStateProbe />
        <RefreshProbe />
      </AppProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('session-state').props.children).toBe('true:authenticated:true');
      expect(screen.getByTestId('workspace-refreshing').props.children).toBe('false');
    });

    const pending = pendingRename();
    await saveOfflineOutbox(user.id, [pending]);
    mockSession.mockRejectedValueOnce(new ApiError(401, 'SESSION_EXPIRED', 'Session expired'));

    await fireEvent.press(screen.getByTestId('refresh-workspace'));

    await waitFor(() => {
      expect(screen.getByTestId('session-state').props.children).toBe('true:expired:true');
    });
    expect(mockClearSessionToken).toHaveBeenCalledTimes(1);
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([pending]);
  });

  it('keeps direct refresh and automatic recovery local after restarting in manual offline mode', async () => {
    mockSession.mockResolvedValue({ user });
    const initial = await renderSession();
    await act(async () => {
      await initial.result.current.actions.setOfflineMode({ enabled: true });
    });
    expect(initial.result.current.state).toMatchObject({ online: false, offlineMode: true });
    await saveOfflineOutbox(user.id, [pendingRename()]);
    await initial.unmount();
    jest.clearAllMocks();

    const restored = await renderSession();
    expect(restored.result.current.state).toMatchObject({
      online: false,
      offlineMode: true,
      sessionStatus: 'authenticated',
      offlinePendingCount: 1,
    });
    await act(async () => {
      const { actions } = restored.result.current;
      await actions.refresh();
      await actions.refreshIfStale();
      await actions.setOnline({ online: true });
      await actions.hydrate();
    });
    expect(mockSession).not.toHaveBeenCalled();
    expect(mockListCabinets).not.toHaveBeenCalled();
    expect(mockRenameCabinet).not.toHaveBeenCalled();
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([pendingRename()]);
    expect(restored.result.current.state).toMatchObject({ online: false, offlineMode: true });
  });

  it('leaves manual offline mode only after an explicit attempt syncs successfully', async () => {
    mockSession.mockResolvedValue({ user });
    const { result } = await renderSession();
    await act(async () => {
      await result.current.actions.setOnline({ online: false });
      await result.current.actions.setOfflineMode({ enabled: true });
    });
    const pending = pendingRename();
    await saveOfflineOutbox(user.id, [pending]);
    const interrupted = new ApiError(503, 'SERVICE_UNAVAILABLE', 'Temporary service failure');
    mockRenameCabinet.mockRejectedValueOnce(interrupted);

    await act(async () => {
      await expect(result.current.actions.setOfflineMode({ enabled: false })).rejects.toBe(interrupted);
      await result.current.actions.refreshIfStale();
    });
    expect(result.current.state).toMatchObject({ online: false, offlineMode: true, offlinePendingCount: 1 });
    await expect(loadOfflineMode(user.id)).resolves.toBe(true);
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([pending]);
    expect(mockRenameCabinet).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.actions.setOfflineMode({ enabled: false });
    });
    expect(mockRenameCabinet).toHaveBeenCalledTimes(2);
    expect(result.current.state).toMatchObject({ online: true, offlineMode: false, offlinePendingCount: 0 });
    await expect(loadOfflineMode(user.id)).resolves.toBe(false);
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
  });

  it('keeps manual mode if the workspace cannot reload, and shows genuine conflicts after recovery', async () => {
    mockSession.mockResolvedValue({ user });
    const { result } = await renderSession();
    await act(async () => {
      await result.current.actions.setOfflineMode({ enabled: true });
    });
    const unavailable = new ApiError(0, 'REQUEST_TIMEOUT', 'Workspace request timed out');
    mockListCabinets.mockRejectedValueOnce(unavailable);

    await act(async () => {
      await expect(result.current.actions.setOfflineMode({ enabled: false })).rejects.toBe(unavailable);
    });
    expect(result.current.state).toMatchObject({ online: false, offlineMode: true });
    await expect(loadOfflineMode(user.id)).resolves.toBe(true);

    await saveOfflineOutbox(user.id, [pendingRename()]);
    mockRenameCabinet.mockRejectedValueOnce(new ApiError(403, 'MEMBERSHIP_REQUIRED', 'Membership changed'));
    await act(async () => {
      await result.current.actions.setOfflineMode({ enabled: false });
    });
    expect(result.current.state).toMatchObject({ online: true, offlineMode: false, offlineConflictCount: 1 });
    await expect(loadOfflineMode(user.id)).resolves.toBe(false);
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([
      expect.objectContaining({ status: 'conflict', conflictCode: 'MEMBERSHIP_REQUIRED' }),
    ]);
  });

  it('does not start sending queued changes when manual mode is selected during an automatic refresh', async () => {
    mockSession.mockResolvedValue({ user });
    const { result } = await renderSession();
    await saveOfflineOutbox(user.id, [pendingRename()]);
    let finishSession!: (value: { user: CurrentUserAccount }) => void;
    mockSession.mockImplementationOnce(() => new Promise((resolve) => { finishSession = resolve; }));

    const refreshing = result.current.actions.refresh();
    await waitFor(() => expect(mockSession).toHaveBeenCalledTimes(2));
    await act(async () => {
      await result.current.actions.setOfflineMode({ enabled: true });
      finishSession({ user });
      await refreshing;
    });
    expect(mockRenameCabinet).not.toHaveBeenCalled();
    expect(mockListCabinets).toHaveBeenCalledTimes(1);
    expect(result.current.state).toMatchObject({ online: false, offlineMode: true });
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([pendingRename()]);
  });

  it('records an in-flight upload and pauses before sending the next item', async () => {
    mockSession.mockResolvedValue({ user });
    const { result } = await renderSession();
    const second = pendingRename('request-second-rename');
    await saveOfflineOutbox(user.id, [pendingRename(), second]);
    let finishUpload!: () => void;
    mockRenameCabinet.mockImplementationOnce(() => new Promise<void>((resolve) => { finishUpload = resolve; }));

    const refreshing = result.current.actions.refresh();
    await waitFor(() => expect(mockRenameCabinet).toHaveBeenCalledTimes(1));
    await act(async () => {
      await result.current.actions.setOfflineMode({ enabled: true });
      finishUpload();
      await refreshing;
    });
    expect(mockRenameCabinet).toHaveBeenCalledTimes(1);
    expect(mockListCabinets).toHaveBeenCalledTimes(1);
    expect(result.current.state).toMatchObject({ online: false, offlineMode: true, offlinePendingCount: 1 });
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([second]);
  });

  describe('checkout acknowledgements', () => {
    const cabinet = cachedWorkspace().cabinets[0]!;
    const key = {
      id: 'key-test', cabinetId: cabinet.id, slotId: 'slot-test', name: 'Key', note: '',
      status: 'available', createdAt: cabinet.createdAt, updatedAt: cabinet.createdAt,
    };
    const input = { keyId: key.id, borrowerName: 'Borrower', checkedOutAt: cabinet.createdAt };
    const committed = {
      key: { ...key, status: 'borrowed' },
      event: {
        id: 'event-test', type: 'checkout', cabinetId: cabinet.id, keyId: key.id,
        relatedLoanId: 'loan-test', actorId: user.id, occurredAt: input.checkedOutAt,
        reversible: false, summaryData: { borrowerName: input.borrowerName },
      },
      cabinetVersion: cabinet.version + 1,
    };

    beforeEach(() => {
      mockSession.mockResolvedValue({ user });
      mockListCabinets.mockResolvedValue([{ cabinet, sku: { id: cabinet.skuId } }]);
      mockGetCabinet.mockResolvedValue({
        keys: [key], slots: [],
        members: [{ user, membership: { id: 'member-test', cabinetId: cabinet.id, userId: user.id, active: true } }],
      });
    });

    it('keeps a confirmed checkout when cache persistence and the background refresh fail', async () => {
      const { result } = await renderSession();
      const refreshing = deferred<{ user: CurrentUserAccount }>();
      mockSession.mockReturnValueOnce(refreshing.promise);
      mockCheckoutKey.mockResolvedValueOnce(committed);
      jest.mocked(AsyncStorage.setItem).mockClear().mockRejectedValueOnce(new Error('Storage unavailable'));
      await act(async () => {
        await result.current.actions.checkOutKey(input);
      });
      expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
      expect(result.current.state.keys).toEqual([committed.key]);
      expect(result.current.state.loans).toMatchObject([{ id: 'loan-test', status: 'active', ...input }]);
      expect(result.current.state.events).toEqual([committed.event]);
      expect(result.current.state.cabinets[0]?.version).toEqual(committed.cabinetVersion);

      await act(async () => {
        refreshing.reject(new ApiError(0, 'REQUEST_TIMEOUT', 'Request timed out'));
      });
      await waitFor(() => expect(result.current.state.online).toBe(false));
      expect(result.current.state.loans).toMatchObject([{ id: 'loan-test' }]);
      await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
    });

    it('continues to queue single-admin offline checkouts once with their local loan ID', async () => {
      const { result } = await renderSession();
      await act(async () => {
        await result.current.actions.setOfflineMode({ enabled: true });
        await result.current.actions.checkOutKey(input);
      });
      expect(mockCheckoutKey).not.toHaveBeenCalled();
      expect(result.current.state.loans).toMatchObject([{
        id: result.current.state.events[0]?.relatedLoanId,
        status: 'active',
        ...input,
      }]);
      await expect(loadOfflineOutbox(user.id)).resolves.toMatchObject([{ type: 'checkout', keyId: key.id }]);
    });

    it('does not overwrite a newer cabinet version when a response arrives late', async () => {
      const { result } = await renderSession();
      const writing = deferred<typeof committed>();
      mockCheckoutKey.mockReturnValueOnce(writing.promise);
      const operation = result.current.actions.checkOutKey(input);
      const newer = { ...cabinet, version: committed.cabinetVersion + 1 };
      mockListCabinets.mockResolvedValue([{ cabinet: newer, sku: { id: cabinet.skuId } }]);
      await act(async () => { await result.current.actions.refresh(); });
      mockSession.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Request timed out'));
      await act(async () => {
        writing.resolve(committed);
        await operation;
      });
      expect(result.current.state.cabinets[0]?.version).toEqual(newer.version);
      expect(result.current.state.keys).toEqual([key]);
      expect(result.current.state.loans).toEqual([]);
    });

    it('does not repopulate a signed-out workspace when checkout resolves', async () => {
      const { result } = await renderSession();
      const writing = deferred<typeof committed>();
      mockCheckoutKey.mockReturnValueOnce(writing.promise);
      const operation = result.current.actions.checkOutKey(input);
      await act(async () => {
        await result.current.actions.signOut();
        writing.resolve(committed);
        await operation;
      });
      expect(result.current.state).toMatchObject({ currentUserId: null, keys: [], loans: [], events: [] });
      expect(mockSession).toHaveBeenCalledTimes(1);
    });
  });

  it('restores the current avatar from local storage instead of a backend URI', async () => {
    mockSession.mockResolvedValue({
      user: { ...user, avatarUri: 'file:///another-device/avatar.jpg' },
    });
    mockLoadLocalProfileAvatar.mockResolvedValue(
      'file:///documents/profile-avatars/user-session-recovery.jpg',
    );

    const screen = await render(
      <AppProvider>
        <SessionStateProbe />
      </AppProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('avatar-state').props.children).toBe(
        'file:///documents/profile-avatars/user-session-recovery.jpg',
      );
    });
  });

  it('keeps the account and cabinet summary visible when cabinet details fail to load', async () => {
    const summary: CabinetSummary = {
      cabinet: {
        id: 'cabinet-partial-load',
        skuId: 'sku-partial-load',
        deviceUuid: '39d8fab3-fbf5-4d98-8f37-1033c790e657',
        name: 'Android Cabinet',
        location: '',
        timeZone: 'Asia/Shanghai',
        status: 'offline',
        lastSyncedAt: '2026-09-10T08:00:00.000Z',
        createdAt: '2026-09-10T08:00:00.000Z',
        version: 1,
      },
      sku: {
        id: 'sku-partial-load',
        sku: 'ANDROID-24',
        model: 'Android 24',
        name: 'Android Cabinet',
        color: 'Black',
        capacity: 24,
        description: '',
        imageAsset: 'cabinet-bg5163-bk',
      },
      metrics: {
        capacity: 24,
        occupied: 0,
        available: 0,
        borrowed: 0,
        empty: 24,
        overdue: 0,
      },
    };
    mockSession.mockResolvedValue({ user });
    mockListCabinets.mockResolvedValue([summary]);
    mockGetCabinet.mockRejectedValue(
      new ApiError(0, 'REQUEST_TIMEOUT', 'Request timed out'),
    );

    const screen = await render(
      <AppProvider>
        <SessionStateProbe />
      </AppProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-state').props.children).toBe(
        'true:authenticated:false',
      );
    });
    expect(screen.getByTestId('cabinet-count').props.children).toBe(1);
    expect(mockClearSessionToken).not.toHaveBeenCalled();
  });

  it('persists a selected avatar locally and never sends its URI to the backend', async () => {
    mockSession.mockResolvedValue({ user });

    const screen = await render(
      <AppProvider>
        <SessionStateProbe />
        <ProfileUpdateProbe />
      </AppProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('session-state').props.children).toBe('true:authenticated:true');
      expect(screen.getByTestId('workspace-refreshing').props.children).toBe('false');
    });

    await act(async () => {
      fireEvent.press(screen.getByTestId('update-profile'));
    });

    expect(mockUpdateProfile).toHaveBeenCalledWith(
      'persisted-session-token',
      expect.objectContaining({ avatarUri: null, displayName: 'Local Avatar' }),
    );
    expect(mockUpdateProfile.mock.calls[0]?.[1]).not.toEqual(
      expect.objectContaining({ avatarUri: 'file:///picker-cache/avatar.png' }),
    );
    expect(mockSaveLocalProfileAvatar).toHaveBeenCalledWith(
      'user-session-recovery',
      'file:///picker-cache/avatar.png',
    );
    expect(screen.getByTestId('avatar-state').props.children).toBe(
      'file:///documents/profile-avatars/user-session-recovery.jpg',
    );
  });
});

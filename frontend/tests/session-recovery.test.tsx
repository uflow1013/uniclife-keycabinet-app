import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CabinetDetail, CabinetEvent, CabinetSummary, CurrentUserAccount, Key, Loan } from '@uniclife/shared';
import { Pressable, Text } from 'react-native';

import { ApiError } from '../src/api/client';
import {
  loadOfflineMode,
  loadOfflineOutbox,
  loadOfflineServerWorkspaceSnapshot,
  loadOfflineWorkspaceSnapshot,
  saveOfflineOutbox,
  saveOfflineWorkspaceSnapshot,
  type OfflineOperation,
  type OfflineWorkspaceSnapshot,
} from '../src/api/offline-storage';
import { AppProvider, useApp } from '../src/app-state/provider';
import { usePrototypeApp } from '../src/features/cabinet-prototype/use-prototype-app';
import { I18nProvider } from '../src/i18n';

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
const mockListLoans = jest.fn();
const mockListEvents = jest.fn();
const mockListFeedbackHistory = jest.fn();
const mockRenameCabinet = jest.fn();
const mockAddKey = jest.fn();
const mockUpdateKey = jest.fn();
const mockDeleteKey = jest.fn();
const mockCheckoutKey = jest.fn();
const mockSyncLoan = jest.fn();
const mockReturnKey = jest.fn();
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
    addKey: (...args: unknown[]) => mockAddKey(...args),
    updateKey: (...args: unknown[]) => mockUpdateKey(...args),
    deleteKey: (...args: unknown[]) => mockDeleteKey(...args),
    checkoutKey: (...args: unknown[]) => mockCheckoutKey(...args),
    syncLoan: (...args: unknown[]) => mockSyncLoan(...args),
    getCabinet: (...args: unknown[]) => mockGetCabinet(...args),
    listCabinets: (...args: unknown[]) => mockListCabinets(...args),
    listEvents: (...args: unknown[]) => mockListEvents(...args),
    listFeedbackHistory: (...args: unknown[]) => mockListFeedbackHistory(...args),
    listLoans: (...args: unknown[]) => mockListLoans(...args),
    renameCabinet: (...args: unknown[]) => mockRenameCabinet(...args),
    returnKey: (...args: unknown[]) => mockReturnKey(...args),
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

function conflictedLoan(cabinetId: string, keyId: string): OfflineOperation[] {
  const common = {
    cabinetId, keyId, actorUserId: user.id, createdAt: '2026-12-14T07:30:00.000Z', baseCabinetVersion: 1,
  };
  return [{
    ...common, type: 'checkout', id: 'local-checkout-a', status: 'conflict', conflictCode: 'LOAN_TIME_OVERLAP',
    input: { requestId: 'local-checkout-a', borrowerName: 'A', checkedOutAt: common.createdAt },
  }, {
    ...common, type: 'return', id: 'local-return-a', status: 'pending',
    input: { requestId: 'local-return-a', loanId: 'local-loan-local-checkout-a', returnedAt: '2026-12-14T10:30:00.000Z' },
  }];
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

function cabinetSummary(id: string): CabinetSummary {
  return {
    cabinet: { ...cachedWorkspace().cabinets[0]!, id },
    sku: {
      id: 'sku-cached-test',
      sku: 'ANDROID-24',
      model: 'Android 24',
      name: 'Android Cabinet',
      color: 'Black',
      capacity: 24,
      description: '',
      imageAsset: 'cabinet-bg5163-bk',
    },
    metrics: { capacity: 24, occupied: 0, available: 0, borrowed: 0, empty: 24, overdue: 0 },
  };
}

function cabinetDetail(summary: CabinetSummary, keys: Key[]): Omit<CabinetDetail, 'activeLoans'> {
  const cabinetId = summary.cabinet.id;
  return {
    ...summary,
    slots: keys.map(({ slotId, id }, index) => ({
      id: slotId,
      cabinetId,
      keyId: id,
      position: index + 1,
    })),
    keys,
    members: [{
      user,
      membership: {
        id: `membership-${cabinetId}`,
        cabinetId,
        userId: user.id,
        role: 'super_admin',
        active: true,
        joinedAt: user.createdAt,
      },
    }],
  };
}

function workspaceKey(cabinetId: string, id: string, status: Key['status'] = 'borrowed'): Key {
  return {
    id,
    cabinetId,
    slotId: `slot-${id}`,
    name: id,
    note: '',
    status,
    createdAt: user.createdAt,
    updatedAt: user.createdAt,
  };
}

function workspaceLoan(key: Key, status: Loan['status'] = 'active'): Loan {
  return {
    id: `loan-${key.id}`,
    cabinetId: key.cabinetId,
    keyId: key.id,
    status,
    borrowerName: 'Test borrower',
    operatorId: user.id,
    checkedOutAt: user.createdAt,
    checkoutEventId: `checkout-${key.id}`,
  };
}

function mockSharedCabinet() {
  const summary = cabinetSummary('cabinet-shared-test');
  const cabinetId = summary.cabinet.id;
  const availableKey = workspaceKey(cabinetId, 'shared-key-available', 'available');
  const borrowedKey = workspaceKey(cabinetId, 'shared-key-borrowed');
  const borrowedLoan = workspaceLoan(borrowedKey);
  const emptySlot = { id: 'shared-empty-slot', cabinetId, keyId: null, position: 3 };
  const existing = cabinetDetail(summary, [availableKey, borrowedKey]);
  const member = { ...user, id: 'user-shared-test-member' };
  const detail = {
    ...existing,
    slots: [...existing.slots, emptySlot],
    members: [...existing.members, {
      user: member,
      membership: {
        ...existing.members[0]!.membership,
        id: 'shared-test-member',
        userId: member.id,
        role: 'admin' as const,
      },
    }],
    activeLoans: [borrowedLoan],
  };
  mockSession.mockResolvedValue({ user });
  mockListCabinets.mockResolvedValue([summary]);
  mockGetCabinet.mockResolvedValue(detail);
  return { cabinetId, availableKey, borrowedKey, borrowedLoan, emptySlot, detail };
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

  it('clears the local session for the auth guard even when remote sign-out fails', async () => {
    mockSession.mockResolvedValueOnce({ user });
    const failedRequest = new ApiError(404, 'NOT_FOUND', 'Sign-out failed');
    mockSignOut.mockRejectedValueOnce(failedRequest);
    const { result } = await renderSession();
    expect(result.current.state.sessionStatus).toBe('authenticated');

    await act(async () => {
      await expect(result.current.actions.signOut()).rejects.toBe(failedRequest);
    });

    expect(mockClearSessionToken).toHaveBeenCalledTimes(1);
    expect(mockClearSessionUser).toHaveBeenCalledTimes(1);
    expect(result.current.state).toMatchObject({
      hydrated: true, sessionStatus: 'anonymous', currentUserId: null, cabinets: [],
    });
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

  it('discards only the reviewed conflict and its paired return, without waiting for a refresh or reviving it', async () => {
    const { cabinetId, availableKey } = mockSharedCabinet();
    const { result } = await renderSession();
    const queue = conflictedLoan(cabinetId, availableKey.id);
    const other: OfflineOperation = { ...pendingRename(), status: 'conflict', conflictCode: 'EDIT_CONFLICT' };
    const waiting = deferred<void>();
    mockRenameCabinet.mockReturnValueOnce(waiting.promise);
    const independent = pendingRename('unrelated-request');
    independent.cabinetId = 'independent-cabinet';
    await saveOfflineOutbox(user.id, [...queue, other, independent]);
    const refreshing = result.current.actions.refresh();
    await waitFor(() => expect(mockRenameCabinet).toHaveBeenCalledTimes(1));
    await expect(result.current.actions.listOfflineConflicts()).resolves.toMatchObject([
      { dependentCount: 1, keyName: availableKey.name, returnedAt: '2026-12-14T10:30:00.000Z' },
      { dependentCount: 0 },
    ]);
    await act(async () => {
      const discard = { type: 'discard', expectedDependentCount: 1 } as const;
      await expect(result.current.actions.resolveOfflineConflict(queue[0].id, discard)).resolves.toBe('resolved');
      await expect(result.current.actions.resolveOfflineConflict(queue[0].id, discard)).resolves.toBe('stale');
      await expect(loadOfflineOutbox(user.id)).resolves.toEqual([other, independent]);
      waiting.resolve();
      await refreshing;
    });
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([other]);
    expect(mockSyncLoan).not.toHaveBeenCalled();
    expect(mockReturnKey).not.toHaveBeenCalled();
    expect(result.current.state.offlineConflictCount).toBe(1);
  });

  it('persists a correction before sending, returns pending on delay, and settles the original pair exactly once', async () => {
    const { cabinetId, availableKey } = mockSharedCabinet();
    const { result } = await renderSession();
    const queue = conflictedLoan(cabinetId, availableKey.id);
    await saveOfflineOutbox(user.id, queue);
    const waiting = deferred<{ loanId: string }>();
    mockSyncLoan.mockReturnValueOnce(waiting.promise);
    const correction = {
      type: 'correct' as const,
      checkedOutAt: '2026-12-14T07:30:00.000Z',
      returnedAt: '2026-12-14T09:30:00.000Z',
      reason: 'Checked the sign-out sheet',
    };
    const sending = result.current.actions.resolveOfflineConflict(queue[0].id, correction);
    await waitFor(() => expect(mockSyncLoan).toHaveBeenCalledTimes(1));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1501);
      await expect(sending).resolves.toBe('pending');
      await expect(loadOfflineOutbox(user.id)).resolves.toMatchObject([
        { status: 'pending', correction: { reason: correction.reason, originalReturnedAt: '2026-12-14T10:30:00.000Z' } },
        { status: 'pending', input: { returnedAt: correction.returnedAt } },
      ]);
      await expect(result.current.actions.resolveOfflineConflict(queue[0].id, correction)).resolves.toBe('stale');
      waiting.resolve({ loanId: 'confirmed-loan' });
    });
    await waitFor(() => expect(result.current.state.offlinePendingCount).toBe(0));
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
    expect(mockSyncLoan).toHaveBeenCalledTimes(1);
    expect(mockReturnKey).not.toHaveBeenCalled();
  });

  it('does not report success if the selected record still conflicts', async () => {
    const { cabinetId, availableKey } = mockSharedCabinet();
    const { result } = await renderSession();
    const queue = conflictedLoan(cabinetId, availableKey.id);
    await saveOfflineOutbox(user.id, queue);
    mockSyncLoan.mockRejectedValueOnce(new ApiError(409, 'LOAN_TIME_OVERLAP', 'Still overlapping'));
    await act(async () => {
      await expect(result.current.actions.resolveOfflineConflict(queue[0].id, { type: 'retry' })).resolves.toBe('conflict');
    });
    await expect(result.current.actions.listOfflineConflicts()).resolves.toMatchObject([
      { operation: { conflictCode: 'LOAN_TIME_OVERLAP' }, dependentCount: 1 },
    ]);
    expect(mockSyncLoan).toHaveBeenCalledTimes(1);
  });

  it('saves immediately, then sends dependent checkout and return once with the acknowledged IDs', async () => {
    const { cabinetId, emptySlot, detail } = mockSharedCabinet();
    const { result } = await renderSession();
    const create = deferred<{ key: Key; cabinetVersion: number }>();
    const checkout = deferred<{ loanId: string }>();
    const key = { ...workspaceKey(cabinetId, 'actual-key', 'available'), slotId: emptySlot.id };
    const event: CabinetEvent = {
      id: 'actual-return-event', cabinetId, keyId: key.id, actorId: user.id, type: 'return',
      occurredAt: '2026-12-15T07:40:00.000Z', reversible: false, relatedLoanId: 'actual-loan', summaryData: {},
    };
    const version = detail.cabinet.version;
    mockAddKey.mockReturnValueOnce(create.promise);
    mockSyncLoan.mockReturnValueOnce(checkout.promise);
    mockReturnKey.mockResolvedValueOnce({ key: { ...key, updatedAt: event.occurredAt }, event, cabinetVersion: version + 3 });
    mockListCabinets.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Workspace read failed'));
    const input = { cabinetId, slotId: emptySlot.id, name: key.name, requestId: 'rapid-create' };
    const localId = 'local-key-rapid-create';
    const borrower = { keyId: localId, borrowerName: 'A', requestId: 'rapid-checkout', checkedOutAt: '2026-12-15T07:30:00.000Z' };
    await act(async () => {
      await expect(result.current.actions.addKey(input)).resolves.toMatchObject({ id: localId });
      await expect(result.current.actions.addKey({ ...input, requestId: 'second-create' }))
        .rejects.toMatchObject({ code: 'SLOT_OCCUPIED' });
    });
    await waitFor(() => expect(mockAddKey).toHaveBeenCalledTimes(1));
    await act(async () => {
      await expect(result.current.actions.checkOutKey(borrower)).resolves.toMatchObject({
        key: { id: localId, status: 'borrowed' }, event: { relatedLoanId: 'local-loan-rapid-checkout' },
      });
      await expect(result.current.actions.checkOutKey({ ...borrower, requestId: 'double-tap' }))
        .rejects.toMatchObject({ code: 'KEY_NOT_AVAILABLE' });
    });
    expect(result.current.state).toMatchObject({ online: true, offlinePendingCount: 2 });
    await expect(loadOfflineWorkspaceSnapshot(user.id)).resolves.toMatchObject({
      keys: expect.arrayContaining([expect.objectContaining({ id: localId, status: 'borrowed' })]),
    });
    expect(mockSyncLoan).not.toHaveBeenCalled();
    await act(async () => { create.resolve({ key, cabinetVersion: version + 1 }); });
    await waitFor(() => expect(mockSyncLoan).toHaveBeenCalledTimes(1));
    expect(mockSyncLoan).toHaveBeenCalledWith(expect.any(String), key.id, expect.objectContaining({
      checkout: expect.objectContaining({ requestId: borrower.requestId, borrowerName: 'A' }),
    }));
    expect(result.current.state.keys).toContainEqual(expect.objectContaining({ id: key.id, status: 'borrowed' }));
    expect(result.current.state.syncedIds?.get(localId)).toBe(key.id);
    await act(async () => {
      await result.current.actions.returnKey({
        keyId: localId, loanId: 'local-loan-rapid-checkout', requestId: 'rapid-return', returnedAt: event.occurredAt,
      });
    });
    await expect(loadOfflineOutbox(user.id)).resolves.toMatchObject([
      { type: 'checkout', keyId: key.id },
      { type: 'return', keyId: key.id, input: { loanId: 'local-loan-rapid-checkout' } },
    ]);
    expect(mockReturnKey).not.toHaveBeenCalled();
    await act(async () => { checkout.resolve({ loanId: 'actual-loan' }); });
    await waitFor(() => expect(result.current.state).toMatchObject({ online: false, offlinePendingCount: 0 }));
    expect(mockReturnKey).toHaveBeenCalledWith(expect.any(String), key.id, expect.objectContaining({
      loanId: 'actual-loan', requestId: 'rapid-return',
    }));
    expect(mockAddKey).toHaveBeenCalledTimes(1);
    expect(mockSyncLoan).toHaveBeenCalledTimes(1);
    expect(mockReturnKey).toHaveBeenCalledTimes(1);
    expect(mockCheckoutKey).not.toHaveBeenCalled();
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
    await expect(loadOfflineServerWorkspaceSnapshot(user.id)).resolves.toMatchObject({
      keys: expect.arrayContaining([{ ...key, updatedAt: event.occurredAt }]),
      loans: expect.arrayContaining([expect.objectContaining({
        id: event.relatedLoanId, keyId: key.id, status: 'returned', returnedAt: event.occurredAt, returnEventId: event.id,
      })]),
      events: expect.arrayContaining([event]),
    });
  });

  it('retries an overlapping checkout once with a return saved while the checkout was in flight', async () => {
    const { availableKey } = mockSharedCabinet();
    const { result } = await renderSession();
    const first = deferred<never>();
    const checkout = { requestId: 'overlap-checkout', checkedOutAt: '2026-12-15T07:30:00.000Z', borrowerName: 'A' };
    const returned = { requestId: 'overlap-return', returnedAt: '2026-12-15T07:40:00.000Z' };
    mockSyncLoan.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ loanId: 'completed-loan' });
    await act(async () => {
      await result.current.actions.checkOutKey({ keyId: availableKey.id, ...checkout });
    });
    await waitFor(() => expect(mockSyncLoan).toHaveBeenCalledTimes(1));
    expect(mockSyncLoan.mock.calls[0][2].returned).toBeUndefined();
    await act(async () => {
      await result.current.actions.returnKey({ keyId: availableKey.id, loanId: 'local-loan-overlap-checkout', ...returned });
      first.reject(new ApiError(409, 'LOAN_TIME_OVERLAP', 'Open loan overlaps a later loan'));
    });
    await waitFor(() => expect(result.current.state).toMatchObject({ offlinePendingCount: 0, offlineConflictCount: 0 }));
    expect(mockSyncLoan).toHaveBeenCalledTimes(2);
    expect(mockSyncLoan).toHaveBeenLastCalledWith(expect.any(String), availableKey.id, expect.objectContaining({
      checkout: expect.objectContaining(checkout), returned,
    }));
    expect(mockReturnKey).not.toHaveBeenCalled();
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
  });

  it('removes a conflicting local checkout even if the cabinet detail refresh fails', async () => {
    const { availableKey, borrowedLoan } = mockSharedCabinet();
    const { result } = await renderSession();
    mockSyncLoan.mockRejectedValueOnce(new ApiError(409, 'LOAN_TIME_OVERLAP', 'Overlapping loan'));
    mockGetCabinet.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Cabinet refresh failed'));
    await act(async () => {
      await result.current.actions.checkOutKey({ keyId: availableKey.id, borrowerName: 'A', requestId: 'failed-checkout' });
    });
    await waitFor(() => expect(result.current.state).toMatchObject({
      online: false, offlinePendingCount: 0, offlineConflictCount: 1,
    }));
    expect(result.current.state.keys).toContainEqual(availableKey);
    expect(result.current.state.loans).toEqual([borrowedLoan]);
    expect(result.current.state.events).not.toContainEqual(expect.objectContaining({ keyId: availableKey.id }));
    await expect(loadOfflineOutbox(user.id)).resolves.toMatchObject([
      { id: 'failed-checkout', status: 'conflict', conflictCode: 'LOAN_TIME_OVERLAP' },
    ]);
  });

  it('retries a transient failure with the same request ID and keeps an occupied slot for review', async () => {
    const { cabinetId, emptySlot, detail } = mockSharedCabinet();
    const { result } = await renderSession();
    const input = { cabinetId, slotId: emptySlot.id, name: 'My local key', requestId: 'shared-retry' };
    mockAddKey.mockRejectedValueOnce(new ApiError(503, 'UNAVAILABLE', 'Unavailable'))
      .mockRejectedValueOnce(new ApiError(409, 'SLOT_OCCUPIED', 'Already occupied'));
    await act(async () => { await result.current.actions.addKey(input); });
    await waitFor(() => expect(mockAddKey).toHaveBeenCalledTimes(1));
    expect(result.current.state).toMatchObject({ online: true, offlinePendingCount: 1, offlineRetryPending: true });
    await expect(loadOfflineOutbox(user.id)).resolves.toMatchObject([{ id: input.requestId, status: 'pending' }]);
    const other = { ...workspaceKey(cabinetId, 'other-key', 'available'), slotId: emptySlot.id };
    mockGetCabinet.mockResolvedValueOnce({
      ...detail, keys: [...detail.keys, other], slots: detail.slots.map(slot =>
        slot.id === other.slotId ? { ...slot, keyId: other.id } : slot),
    });
    await act(async () => { await result.current.actions.refresh(); });
    expect(mockAddKey).toHaveBeenCalledTimes(2);
    expect(mockAddKey.mock.calls[0]).toEqual(mockAddKey.mock.calls[1]);
    expect(result.current.state).toMatchObject({ offlinePendingCount: 0, offlineConflictCount: 1 });
    expect(result.current.state.keys).toContainEqual(other);
    expect(result.current.state.keys.some(key => key.name === input.name)).toBe(false);
    await expect(result.current.actions.listOfflineConflicts()).resolves.toMatchObject([
      { operation: { id: input.requestId, conflictCode: 'SLOT_OCCUPIED' } },
    ]);
  });

  it('does not report or transmit an addition when the durable outbox write fails', async () => {
    const { cabinetId, emptySlot } = mockSharedCabinet();
    const { result } = await renderSession();
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('Storage full'));
    await act(async () => {
      await expect(result.current.actions.addKey({
        cabinetId, slotId: emptySlot.id, name: 'Disk error', requestId: 'storage-failure',
      })).rejects.toThrow('Storage full');
    });
    expect(mockAddKey).not.toHaveBeenCalled();
    expect(result.current.state.offlinePendingCount).toBe(0);
    expect(result.current.state.slots).toContainEqual(emptySlot);
  });

  it('queues shared key work after disconnect, pauses it in manual offline mode, and replays it on exit', async () => {
    const { cabinetId, availableKey, borrowedKey, borrowedLoan, emptySlot, detail } = mockSharedCabinet();
    const { result } = await renderSession();
    const addInput = { cabinetId, slotId: emptySlot.id, name: 'Queued shared key', requestId: 'shared-add' };
    let queuedKeyId = '';
    let queuedLoanId: string | undefined;
    await act(async () => {
      const { actions } = result.current;
      await actions.setOnline({ online: false });
      const key = await actions.addKey(addInput);
      queuedKeyId = key.id;
      const { event } = await actions.checkOutKey({ keyId: key.id, borrowerName: 'Test borrower', requestId: 'shared-checkout' });
      queuedLoanId = event.relatedLoanId ?? undefined;
      await actions.returnKey({ keyId: key.id, loanId: queuedLoanId, requestId: 'shared-return' });
      await actions.setOfflineMode({ enabled: true });
      await expect(actions.addKey({ ...addInput, requestId: 'blocked-add' })).rejects.toMatchObject({ code: 'OFFLINE' });
      await expect(actions.checkOutKey({ keyId: availableKey.id, borrowerName: 'Blocked', requestId: 'blocked-checkout' }))
        .rejects.toMatchObject({ code: 'OFFLINE' });
      await expect(actions.returnKey({ keyId: borrowedKey.id, loanId: borrowedLoan.id, requestId: 'blocked-return' }))
        .rejects.toMatchObject({ code: 'OFFLINE' });
      await actions.refreshIfStale();
    });
    expect(result.current.state).toMatchObject({ online: false, offlineMode: true, offlinePendingCount: 3 });
    expect(result.current.state.keys.find((key) => key.id === queuedKeyId)?.status).toBe('available');
    expect(queuedKeyId).toBe('local-key-shared-add');
    expect(queuedLoanId).toBe('local-loan-shared-checkout');
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([
      expect.objectContaining({ type: 'add_key', id: 'shared-add', status: 'pending' }),
      expect.objectContaining({ type: 'checkout', id: 'shared-checkout', keyId: queuedKeyId, status: 'pending' }),
      expect.objectContaining({ type: 'return', id: 'shared-return', keyId: queuedKeyId, input: expect.objectContaining({ loanId: queuedLoanId }) }),
    ]);
    expect(mockAddKey).not.toHaveBeenCalled();
    expect(mockCheckoutKey).not.toHaveBeenCalled();
    expect(mockReturnKey).not.toHaveBeenCalled();

    const syncedKey = { ...workspaceKey(cabinetId, 'shared-key-synced', 'available'), slotId: emptySlot.id };
    mockAddKey.mockResolvedValueOnce({ key: syncedKey });
    mockSyncLoan.mockResolvedValueOnce({ loanId: 'shared-loan-synced' });
    mockGetCabinet.mockResolvedValueOnce({ ...detail, keys: [...detail.keys, syncedKey] });
    await act(async () => { await result.current.actions.setOfflineMode({ enabled: false }); });

    expect(mockAddKey).toHaveBeenCalledWith(expect.any(String), cabinetId, expect.objectContaining({ requestId: 'shared-add' }));
    expect(mockSyncLoan).toHaveBeenCalledWith(expect.any(String), syncedKey.id, expect.objectContaining({
      checkout: expect.objectContaining({ requestId: 'shared-checkout' }),
      returned: expect.objectContaining({ requestId: 'shared-return' }),
    }));
    expect(mockCheckoutKey).not.toHaveBeenCalled();
    expect(mockReturnKey).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ online: true, offlineMode: false, offlinePendingCount: 0 });
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
  });

  it('preserves an in-flight shared write that times out as manual offline mode is selected', async () => {
    const { cabinetId, emptySlot } = mockSharedCabinet();
    const { result } = await renderSession();
    const write = deferred<never>();
    mockAddKey.mockReturnValueOnce(write.promise);
    const saving = result.current.actions.addKey({ cabinetId, slotId: emptySlot.id, name: 'In flight', requestId: 'shared-in-flight' });
    await waitFor(() => expect(mockAddKey).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.actions.setOfflineMode({ enabled: true });
      write.reject(new ApiError(0, 'REQUEST_TIMEOUT', 'Timed out'));
      await saving;
    });

    expect(result.current.state).toMatchObject({ online: false, offlineMode: true, offlinePendingCount: 1 });
    await expect(loadOfflineMode(user.id)).resolves.toBe(true);
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([
      expect.objectContaining({ id: 'shared-in-flight', type: 'add_key', status: 'pending' }),
    ]);
  });

  it('ignores an old background failure after the same account signs in with a new token', async () => {
    const { cabinetId, emptySlot } = mockSharedCabinet();
    const { result } = await renderSession();
    const request = deferred<never>();
    mockAddKey.mockReturnValueOnce(request.promise);
    await act(async () => {
      await expect(result.current.actions.addKey({
        cabinetId, slotId: emptySlot.id, name: 'Old session key', requestId: 'old-session-key',
      })).resolves.toMatchObject({ id: 'local-key-old-session-key' });
    });
    await waitFor(() => expect(mockAddKey).toHaveBeenCalledTimes(1));
    mockSignIn.mockResolvedValueOnce({ user, session: { token: 'new-session-token' } });
    await act(async () => {
      await result.current.actions.signOut();
      await result.current.actions.signIn({ email: user.email, password: 'test-password' });
      request.reject(new ApiError(0, 'REQUEST_TIMEOUT', 'Old request timed out'));
    });
    await waitFor(() => expect(result.current.state.cabinets).toHaveLength(1));

    expect(result.current.state).toMatchObject({ online: true, offlinePendingCount: 0 });
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
  });

  it('keeps the confirmed key and slot when only the follow-up refresh times out', async () => {
    const { cabinetId, emptySlot, detail } = mockSharedCabinet();
    const { result } = await renderSession();
    const syncedKey = { ...workspaceKey(cabinetId, 'already-confirmed', 'available'), slotId: emptySlot.id };
    const cabinetVersion = detail.cabinet.version + 1;
    mockAddKey.mockResolvedValueOnce({ key: syncedKey, cabinetVersion });
    mockListCabinets.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Refresh failed'));

    await act(async () => {
      await expect(result.current.actions.addKey({ cabinetId, slotId: emptySlot.id, name: 'Confirmed', requestId: 'confirmed-shared-key' }))
        .resolves.toMatchObject({ id: 'local-key-confirmed-shared-key' });
    });
    await waitFor(() => expect(result.current.state).toMatchObject({ online: false, offlineMode: false, offlinePendingCount: 0 }));
    expect(result.current.state.keys).toContainEqual(syncedKey);
    expect(result.current.state.slots).toContainEqual({ ...emptySlot, keyId: syncedKey.id });
    expect(result.current.state.cabinets).toContainEqual({ ...detail.cabinet, version: cabinetVersion });
    await expect(loadOfflineWorkspaceSnapshot(user.id)).resolves.toMatchObject({
      keys: expect.arrayContaining([syncedKey]),
      slots: expect.arrayContaining([{ ...emptySlot, keyId: syncedKey.id }]),
    });
    await expect(loadOfflineServerWorkspaceSnapshot(user.id)).resolves.toMatchObject({
      keys: expect.arrayContaining([syncedKey]),
    });
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
  });

  it.each(['update', 'delete'])('keeps a confirmed key %s when another add conflicts and refresh fails', async (change) => {
    const { cabinetId, availableKey, borrowedKey, emptySlot, detail } = mockSharedCabinet();
    mockGetCabinet.mockResolvedValue({ ...detail, members: detail.members.slice(0, 1) });
    const { result } = await renderSession();
    const key = { ...availableKey, name: 'Renamed', updatedAt: '2026-12-15T07:40:00.000Z' };
    const cabinetVersion = detail.cabinet.version + 1;
    const update = change === 'update';
    if (update) mockUpdateKey.mockResolvedValueOnce({ key, cabinetVersion });
    else mockDeleteKey.mockResolvedValueOnce({ deleted: true, cabinetVersion });
    mockAddKey.mockRejectedValueOnce(new ApiError(409, 'SLOT_OCCUPIED', 'Already occupied'));
    mockListCabinets.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Workspace read failed'));

    await act(async () => {
      const { actions } = result.current;
      await actions.setOnline({ online: false });
      if (update) await actions.updateKey({ keyId: key.id, name: key.name, requestId: 'confirmed-update' });
      else await actions.deleteKey({ keyId: key.id, requestId: 'confirmed-delete' });
      await actions.addKey({ cabinetId, slotId: emptySlot.id, name: 'Rejected', requestId: 'rejected-add' });
      await actions.setOnline({ online: true });
    });

    expect(update ? mockUpdateKey : mockDeleteKey).toHaveBeenCalledTimes(1);
    await expect(loadOfflineOutbox(user.id)).resolves.toMatchObject([
      { id: 'rejected-add', status: 'conflict', conflictCode: 'SLOT_OCCUPIED' },
    ]);
    const confirmed = {
      cabinets: [{ id: cabinetId, version: cabinetVersion }],
      keys: update ? [key, borrowedKey] : [borrowedKey],
      slots: detail.slots.map(slot => !update && slot.id === key.slotId ? { ...slot, keyId: null } : slot),
    };
    await expect(loadOfflineServerWorkspaceSnapshot(user.id)).resolves.toMatchObject(confirmed);
    expect(result.current.state).toMatchObject({ ...confirmed, online: false, offlineConflictCount: 1 });
  });

  it('reapplies independent queued work on the confirmed cabinet baseline', async () => {
    const { cabinetId, emptySlot, availableKey, detail } = mockSharedCabinet();
    const { result } = await renderSession();
    const key = { ...workspaceKey(cabinetId, 'confirmed-next-to-queue', 'available'), slotId: emptySlot.id };
    const cabinetVersion = detail.cabinet.version + 1;
    const request = deferred<{ key: Key; cabinetVersion: number }>();
    mockAddKey.mockReturnValueOnce(request.promise);
    const adding = result.current.actions.addKey({ cabinetId, slotId: emptySlot.id, name: key.name, requestId: 'confirmed-next-to-queue' });
    await waitFor(() => expect(mockAddKey).toHaveBeenCalledTimes(1));
    await act(async () => {
      await result.current.actions.setOnline({ online: false });
      await result.current.actions.checkOutKey({ keyId: availableKey.id, borrowerName: 'Pending borrower', requestId: 'still-pending' });
      request.resolve({ key, cabinetVersion });
      await adding;
    });

    await waitFor(() => expect(result.current.state.keys).toContainEqual(key));
    expect(result.current.state.cabinets).toContainEqual({ ...detail.cabinet, version: cabinetVersion + 1 });
    expect(result.current.state.loans).toContainEqual(expect.objectContaining({ id: 'local-loan-still-pending' }));
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([expect.objectContaining({ id: 'still-pending' })]);
    await expect(loadOfflineServerWorkspaceSnapshot(user.id)).resolves.toMatchObject({
      cabinets: expect.arrayContaining([{ ...detail.cabinet, version: cabinetVersion }]),
      keys: expect.arrayContaining([availableKey, key]),
    });
  });

  it('uses the server loan ID from a confirmed checkout when part of the refresh fails', async () => {
    const { cabinetId, availableKey, borrowedLoan, detail } = mockSharedCabinet();
    const { result } = await renderSession();
    const checkedOutAt = '2026-12-15T07:40:00.000Z';
    const expectedReturnAt = '2026-12-15T08:40:00.000Z';
    const key: Key = { ...availableKey, status: 'borrowed', updatedAt: checkedOutAt };
    const event: CabinetEvent = {
      id: 'acknowledged-checkout-event', cabinetId, keyId: key.id, actorId: user.id, type: 'checkout',
      occurredAt: checkedOutAt, reversible: false, relatedLoanId: 'acknowledged-server-loan', summaryData: {},
    };
    const cabinetVersion = detail.cabinet.version + 1;
    mockSyncLoan.mockResolvedValueOnce({ loanId: event.relatedLoanId });
    mockListEvents.mockResolvedValueOnce({ items: [event], actors: [] });
    mockListCabinets.mockResolvedValueOnce([{
      cabinet: { ...detail.cabinet, version: cabinetVersion + 1 },
      sku: detail.sku,
      metrics: detail.metrics,
    }]);
    mockGetCabinet.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Cabinet refresh failed'));
    mockListLoans.mockResolvedValueOnce({ items: [borrowedLoan] });

    const loan = {
      id: event.relatedLoanId, cabinetId, keyId: key.id, borrowerName: 'Acknowledged borrower',
      borrowerContact: 'borrower@example.test', status: 'active', checkedOutAt, expectedReturnAt,
      operatorId: user.id, checkoutEventId: event.id,
    };
    await act(async () => {
      await result.current.actions.checkOutKey({
        keyId: key.id, borrowerName: loan.borrowerName, borrowerContact: loan.borrowerContact,
        checkedOutAt, expectedReturnAt, requestId: 'acknowledged-checkout',
      });
    });
    await waitFor(() => expect(result.current.state).toMatchObject({ online: false, offlinePendingCount: 0 }));
    expect(result.current.state.keys).toContainEqual(key);
    expect(result.current.state.loans).toContainEqual(loan);
    expect(result.current.state.events).toContainEqual(event);
    expect(result.current.state.cabinets).toContainEqual({ ...detail.cabinet, version: cabinetVersion + 1 });
    await expect(loadOfflineWorkspaceSnapshot(user.id)).resolves.toMatchObject({
      loans: expect.arrayContaining([loan]),
    });
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);

    await act(async () => {
      await result.current.actions.returnKey({ keyId: key.id, loanId: event.relatedLoanId, requestId: 'offline-next-return' });
    });
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([
      expect.objectContaining({ type: 'return', input: expect.objectContaining({ loanId: event.relatedLoanId }) }),
    ]);
  });

  it('saves an online return before its response and preserves the next checkout when it arrives', async () => {
    const { cabinetId, borrowedKey, borrowedLoan, detail } = mockSharedCabinet();
    const { result } = await renderSession();
    const returnedAt = '2026-12-15T07:40:00.000Z';
    const input = { keyId: borrowedKey.id, loanId: borrowedLoan.id, returnedAt, requestId: 'instant-return' };
    const key: Key = { ...borrowedKey, status: 'available', updatedAt: returnedAt };
    const event: CabinetEvent = {
      id: 'receipt-return', type: 'return', cabinetId, keyId: key.id, relatedLoanId: borrowedLoan.id,
      actorId: user.id, occurredAt: returnedAt, reversible: false, summaryData: {},
    };
    const returning = deferred<{ key: Key; event: CabinetEvent; cabinetVersion: number }>();
    const borrowing = deferred<{ loanId: string }>();
    mockReturnKey.mockReturnValueOnce(returning.promise);
    mockSyncLoan.mockReturnValueOnce(borrowing.promise);
    mockListCabinets.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Workspace read failed'));
    await act(async () => {
      const actions = result.current.actions;
      await expect(actions.returnKey(input)).resolves.toMatchObject({
        key, event: { relatedLoanId: borrowedLoan.id, occurredAt: returnedAt },
      });
      await expect(actions.returnKey({ ...input, requestId: 'second-return' }))
        .rejects.toMatchObject({ code: 'NO_ACTIVE_LOAN' });
    });
    expect(result.current.state).toMatchObject({ online: true, offlinePendingCount: 1 });
    await expect(loadOfflineWorkspaceSnapshot(user.id)).resolves.toMatchObject({
      keys: expect.arrayContaining([key]), loans: [{ id: borrowedLoan.id, status: 'returned', returnedAt }],
    });
    await expect(loadOfflineOutbox(user.id)).resolves.toMatchObject([
      { type: 'return', status: 'pending', keyId: key.id, input: { loanId: borrowedLoan.id, returnedAt } },
    ]);
    expect(mockReturnKey).toHaveBeenCalledWith(expect.any(String), key.id, expect.objectContaining({
      requestId: input.requestId, loanId: borrowedLoan.id, returnedAt,
    }));
    await act(async () => {
      await result.current.actions.checkOutKey({
        keyId: key.id, borrowerName: 'Next borrower', checkedOutAt: '2026-12-15T07:41:00.000Z', requestId: 'after-return',
      });
    });
    expect(mockSyncLoan).not.toHaveBeenCalled();
    await act(async () => { returning.resolve({ key, event, cabinetVersion: detail.cabinet.version + 4 }); });
    await waitFor(() => expect(mockSyncLoan).toHaveBeenCalledTimes(1));
    expect(result.current.state.keys).toContainEqual(expect.objectContaining({ id: key.id, status: 'borrowed' }));
    expect(result.current.state.loans).toContainEqual(expect.objectContaining({
      id: borrowedLoan.id, status: 'returned', returnEventId: event.id,
    }));
    await act(async () => { borrowing.resolve({ loanId: 'next-loan' }); });
    await waitFor(() => expect(result.current.state.offlinePendingCount).toBe(0));
    expect(result.current.state.loans.filter(loan => loan.status === 'active')).toMatchObject([{ id: 'next-loan' }]);
    expect(mockReturnKey).toHaveBeenCalledTimes(1);
    expect(mockSyncLoan).toHaveBeenCalledTimes(1);
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
  });

  it('retries a timed-out return on restart using its original loan, timestamp and request ID', async () => {
    const { cabinetId, borrowedKey, borrowedLoan, detail } = mockSharedCabinet();
    const initial = await renderSession();
    const returnedAt = '2026-12-15T07:40:00.000Z';
    const key = { ...borrowedKey, status: 'available' as const, updatedAt: returnedAt };
    const event: CabinetEvent = {
      id: 'retry-return-event', type: 'return', cabinetId, keyId: key.id, relatedLoanId: borrowedLoan.id,
      actorId: user.id, occurredAt: returnedAt, reversible: false, summaryData: {},
    };
    mockReturnKey.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Timed out'))
      .mockResolvedValueOnce({ key, event, cabinetVersion: detail.cabinet.version + 1 });
    await act(async () => {
      await initial.result.current.actions.returnKey({ keyId: key.id, loanId: borrowedLoan.id, returnedAt });
    });
    await waitFor(() => expect(initial.result.current.state.online).toBe(false));
    expect(initial.result.current.state.offlinePendingCount).toBe(1);
    await initial.unmount();
    mockGetCabinet.mockResolvedValueOnce({
      ...detail, activeLoans: [], keys: [key], cabinet: { ...detail.cabinet, version: detail.cabinet.version + 1 },
    });
    const resumed = await renderSession();
    expect(mockReturnKey).toHaveBeenCalledTimes(2);
    expect(mockReturnKey.mock.calls[0][2]).toMatchObject({
      loanId: borrowedLoan.id, returnedAt, requestId: expect.any(String),
    });
    expect(mockReturnKey.mock.calls[1]).toEqual(mockReturnKey.mock.calls[0]);
    expect(resumed.result.current.state).toMatchObject({ offlinePendingCount: 0, offlineConflictCount: 0 });
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
  });

  it('keeps the original return by another member and the newer key status if refreshing fails', async () => {
    const { cabinetId, borrowedKey, borrowedLoan, detail } = mockSharedCabinet();
    const { result } = await renderSession();
    const event: CabinetEvent = {
      id: 'earlier-return-event', type: 'return', cabinetId, keyId: borrowedKey.id, relatedLoanId: borrowedLoan.id,
      actorId: detail.members[1]!.user.id, occurredAt: '2026-12-15T07:30:00.000Z', reversible: false, summaryData: {},
    };
    const key = { ...borrowedKey, updatedAt: '2026-12-15T07:35:00.000Z' };
    const cabinetVersion = detail.cabinet.version + 2;
    mockReturnKey.mockResolvedValueOnce({ key, event, cabinetVersion });
    mockListCabinets.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Workspace read failed'));
    await act(async () => {
      await result.current.actions.returnKey({
        keyId: key.id, loanId: borrowedLoan.id, returnedAt: '2026-12-15T07:40:00.000Z', requestId: 'late-return',
      });
    });
    await waitFor(() => expect(result.current.state.online).toBe(false));
    const expected = {
      cabinets: [{ id: cabinetId, version: cabinetVersion }], keys: expect.arrayContaining([key]), events: [event],
      loans: [{ id: borrowedLoan.id, returnedAt: event.occurredAt, returnOperatorId: event.actorId, returnEventId: event.id }],
    };
    expect(result.current.state).toMatchObject(expected);
    await expect(loadOfflineWorkspaceSnapshot(user.id)).resolves.toMatchObject(expected);
    await expect(loadOfflineServerWorkspaceSnapshot(user.id)).resolves.toMatchObject(expected);
  });

  it('does not mark a key as returned on invalid input or local storage failure', async () => {
    const { borrowedKey, borrowedLoan } = mockSharedCabinet();
    const { result } = await renderSession();
    const input = { keyId: borrowedKey.id, loanId: borrowedLoan.id, requestId: 'invalid-return' };
    await act(async () => {
      await expect(result.current.actions.returnKey({ ...input, loanId: 'unrelated-loan' }))
        .rejects.toMatchObject({ code: 'NO_ACTIVE_LOAN' });
      await expect(result.current.actions.returnKey({ ...input, returnedAt: '2026-01-01T00:00:00.000Z' }))
        .rejects.toMatchObject({ code: 'LOAN_TIME_INVALID' });
      jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('Storage full'));
      await expect(result.current.actions.returnKey(input)).rejects.toThrow('Storage full');
    });
    expect(result.current.state.loans).toContainEqual(borrowedLoan);
    expect(result.current.state.keys).toContainEqual(borrowedKey);
    expect(mockReturnKey).not.toHaveBeenCalled();
    await expect(loadOfflineOutbox(user.id)).resolves.toEqual([]);
  });

  it('keeps a confirmed return and exact loan closure when the workspace read fails', async () => {
    const { cabinetId, borrowedKey, borrowedLoan, detail } = mockSharedCabinet();
    const { result } = await renderSession();
    const returnedAt = '2026-12-15T07:40:00.000Z';
    const key: Key = { ...borrowedKey, status: 'available', updatedAt: returnedAt };
    const event: CabinetEvent = {
      id: 'acknowledged-return-event', cabinetId, keyId: key.id, actorId: user.id, type: 'return',
      occurredAt: returnedAt, reversible: false, relatedLoanId: borrowedLoan.id, summaryData: {},
    };
    const cabinetVersion = detail.cabinet.version + 1;
    const returnedLoan = {
      ...borrowedLoan, status: 'returned', returnedAt, returnEventId: event.id, returnOperatorId: user.id,
    };
    mockReturnKey.mockResolvedValueOnce({ key, event, cabinetVersion });
    mockListCabinets.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Workspace read failed'));

    await act(async () => {
      await result.current.actions.returnKey({
        keyId: key.id, loanId: borrowedLoan.id, returnedAt, requestId: 'acknowledged-return',
      });
    });
    expect(result.current.state).toMatchObject({ online: false, offlinePendingCount: 0 });
    expect(result.current.state.keys).toContainEqual(key);
    expect(result.current.state.loans).toContainEqual(returnedLoan);
    expect(result.current.state.events).toContainEqual(event);
    expect(result.current.state.cabinets).toContainEqual({ ...detail.cabinet, version: cabinetVersion });
    await expect(loadOfflineWorkspaceSnapshot(user.id)).resolves.toMatchObject({
      loans: expect.arrayContaining([returnedLoan]),
    });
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

  it('discards an older workspace response after a new connection loss', async () => {
    mockSession.mockResolvedValue({ user });
    const { result } = await renderSession();
    const remote = deferred<CabinetSummary[]>();
    mockListCabinets.mockReturnValueOnce(remote.promise);
    const refreshing = result.current.actions.refresh();
    await waitFor(() => expect(mockListCabinets).toHaveBeenCalledTimes(2));

    await act(async () => {
      await result.current.actions.setOnline({ online: false });
      remote.resolve([]);
      await refreshing;
    });

    expect(result.current.state).toMatchObject({ online: false, workspaceRefreshing: false });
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
    const summary = cabinetSummary('cabinet-partial-load');
    mockSession.mockResolvedValue({ user });
    mockListCabinets.mockResolvedValue([summary]);
    mockGetCabinet.mockRejectedValue(
      new ApiError(0, 'REQUEST_TIMEOUT', 'Request timed out'),
    );

    const hook = await renderSession();
    expect(hook.result.current.state.sessionStatus).toBe('authenticated');
    expect(hook.result.current.state.online).toBe(false);
    expect(hook.result.current.state.cabinets).toEqual([summary.cabinet]);
    expect(mockClearSessionToken).not.toHaveBeenCalled();
  });

  it('combines cabinet active loans with compatible history and preserves borrowed key status', async () => {
    const modern = cabinetSummary('cabinet-current');
    const empty = cabinetSummary('cabinet-returned');
    const legacy = cabinetSummary('cabinet-legacy');
    const currentCabinet = { ...modern.cabinet, name: 'Renamed in detail', version: 6 };
    const staleCabinet = { ...empty.cabinet, name: 'Older name', version: 4 };
    const legacyCabinet = { ...legacy.cabinet, name: 'Versionless name', version: undefined };
    const detailKey = workspaceKey(modern.cabinet.id, 'detail-key');
    const emptyKey = workspaceKey(empty.cabinet.id, 'empty-key', 'available');
    const legacyKey = workspaceKey(legacy.cabinet.id, 'legacy-key');
    const noLoanKey = workspaceKey(legacy.cabinet.id, 'legacy-key-without-loan');
    const pastKey = workspaceKey(modern.cabinet.id, 'past-key', 'available');
    const detailLoan = workspaceLoan(detailKey);
    const staleLoan = workspaceLoan(emptyKey);
    const legacyLoan = workspaceLoan(legacyKey);
    const returnedLoan = workspaceLoan(pastKey, 'returned');

    mockSession.mockResolvedValue({ user });
    mockListCabinets.mockResolvedValue([modern, empty, legacy]);
    mockGetCabinet
      .mockResolvedValueOnce({
        ...cabinetDetail(modern, [detailKey, pastKey]),
        cabinet: currentCabinet,
        activeLoans: [detailLoan],
      })
      .mockResolvedValueOnce({
        ...cabinetDetail(empty, [emptyKey]),
        cabinet: staleCabinet,
        activeLoans: [],
      })
      .mockResolvedValueOnce({
        ...cabinetDetail(legacy, [legacyKey, noLoanKey]),
        cabinet: legacyCabinet,
      });
    mockListLoans.mockResolvedValue({ items: [staleLoan, legacyLoan, returnedLoan] });

    const hook = await renderHook(() => ({
      state: useApp().state,
      app: usePrototypeApp(),
    }), {
      wrapper: ({ children }) => <I18nProvider><AppProvider>{children}</AppProvider></I18nProvider>,
    });
    await waitFor(() => expect(hook.result.current.state.online).toBe(true));
    expect(hook.result.current.state.cabinets).toEqual([currentCabinet, empty.cabinet, legacy.cabinet]);
    expect(hook.result.current.state.loans).toHaveLength(3);
    expect(hook.result.current.state.loans).toEqual(
      expect.arrayContaining([detailLoan, legacyLoan, returnedLoan]),
    );
    expect(hook.result.current.app.keys).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: detailKey.id, status: 'checkedOut', activeLoan: expect.objectContaining({ id: detailLoan.id }) }),
      expect.objectContaining({ id: emptyKey.id, status: 'available', activeLoan: undefined }),
      expect.objectContaining({ id: legacyKey.id, status: 'checkedOut', activeLoan: expect.objectContaining({ id: legacyLoan.id }) }),
      expect.objectContaining({ id: noLoanKey.id, status: 'checkedOut', activeLoan: undefined }),
    ]));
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

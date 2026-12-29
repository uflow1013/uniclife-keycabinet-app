import {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { backendApi } from '@/api/backend';
import { ApiError, isApiError, isNetworkApiError } from '@/api/client';
import {
  loadLocalProfileAvatar,
  removeLocalProfileAvatar,
  saveLocalProfileAvatar,
} from '@/api/profile-avatar-storage';
import {
  clearRegisteredPushToken,
  loadRegisteredPushToken,
} from '@/api/push-token-storage';
import {
  clearSessionToken,
  loadSessionToken,
  saveSessionToken,
} from '@/api/session-token';
import {
  clearSessionUser,
  loadSessionUser,
  saveSessionUser,
} from '@/api/session-user-storage';
import {
  clearOfflineWorkspace,
  loadOfflineOutbox,
  loadOfflineMode,
  loadOfflineServerWorkspaceSnapshot,
  loadOfflineWorkspaceSnapshot,
  saveOfflineOutbox,
  saveOfflineMode,
  saveOfflineServerWorkspaceSnapshot,
  saveOfflineWorkspaceSnapshot,
  snapshotFromState,
  stateFromOfflineSnapshot,
  validateOfflineOperation,
  type OfflineOperation,
} from '@/api/offline-storage';
import { uniqueById } from './collections';
import { applyConfirmedKeyWrite, replaceCabinetProjection, type ConfirmedKeyWrite } from './confirmed-key-write';
import { isOfflineWriteAllowed } from './offline-policy';
import {
  blocksOperation, conflictRoots, describeConflicts, LOCAL_KEY_PREFIX, LOCAL_LOAN_PREFIX,
  localKeyId, localLoanId, pairedReturn, resolveConflict,
} from './offline-conflicts';
import { applyReceipt, mergeReplayQueue, resolveOperationIds, type OfflineReceipt } from './offline-receipt';
import { replayOfflineOperations, shouldReplay } from './offline-replay';
import { AppSelectors, createAppSelectors } from './selectors';
import type {
  AddKeyRequest,
  CabinetEvent,
  CheckoutKeyRequest,
  Key,
  Loan,
  ReturnKeyRequest,
  UpdateKeyRequest,
  WriteOptions,
} from '@uniclife/shared';
import type {
  AppActions,
  AppState,
  CabinetAccessResult,
  CurrentUserAccount,
  QrResolution,
} from './types';

export type AppContextValue = {
  state: AppState;
  currentUser: CurrentUserAccount | null;
  actions: AppActions;
  selectors: AppSelectors;
};

type RefreshOptions = {
  leaveOfflineMode?: boolean;
};

const emptyState = (): AppState => ({
  hydrated: false,
  workspaceRefreshing: false,
  currentUserId: null,
  currentUser: null,
  sessionStatus: 'anonymous',
  online: true,
  offlineMode: false,
  offlineSyncStatus: 'idle',
  offlineSnapshotAt: null,
  offlinePendingCount: 0,
  offlineConflictCount: 0,
  offlineRetryPending: false,
  now: new Date().toISOString(),
  version: 0,
  users: [],
  skus: [],
  qrs: [],
  cabinets: [],
  memberships: [],
  slots: [],
  keys: [],
  loans: [],
  events: [],
  feedbackThreads: [],
});

const AppContext = createContext<AppContextValue | null>(null);
const SESSION_RESTORE_TIMEOUT_MS = 4_000;

function isSessionError(error: unknown): boolean {
  return isApiError(error) &&
    (error.status === 401 || error.code === 'SESSION_REQUIRED' || error.code === 'SESSION_EXPIRED');
}

async function withLocalProfileAvatar(
  user: CurrentUserAccount,
): Promise<CurrentUserAccount> {
  const { avatarUri: _remoteAvatarUri, ...userWithoutAvatar } = user;
  const avatarUri = await loadLocalProfileAvatar(user.id);
  return avatarUri ? { ...userWithoutAvatar, avatarUri } : userWithoutAvatar;
}

function offlineOperationId(prefix: string): string {
  return `offline-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function bumpLocalCabinet(state: AppState, cabinetId: string): AppState {
  return {
    ...state,
    cabinets: state.cabinets.map((cabinet) =>
      cabinet.id === cabinetId
        ? { ...cabinet, version: cabinet.version + 1 }
        : cabinet,
    ),
    version: state.version + 1,
  };
}

function applyOfflineOperation(
  state: AppState,
  operation: OfflineOperation,
): {
  state: AppState;
  key?: Key;
  event?: CabinetEvent;
  cabinet?: AppState['cabinets'][number];
} {
  const occurredAt = operation.type === 'checkout' ? operation.input.checkedOutAt ?? operation.createdAt
    : operation.type === 'return' ? operation.input.returnedAt ?? operation.createdAt : operation.createdAt;
  if (operation.type === 'add_key') {
    const slot = state.slots.find((candidate) => candidate.id === operation.input.slotId);
    if (!slot || slot.cabinetId !== operation.cabinetId) {
      throw new ApiError(404, 'SLOT_NOT_FOUND', '槽位不存在');
    }
    if (slot.keyId) {
      throw new ApiError(409, 'SLOT_OCCUPIED', '该槽位已有钥匙');
    }
    const keyId = localKeyId(operation.id);
    const key: Key = {
      id: keyId,
      cabinetId: operation.cabinetId,
      slotId: slot.id,
      name: operation.input.name,
      note: operation.input.note ?? '',
      status: 'available',
      createdAt: occurredAt,
      updatedAt: occurredAt,
    };
    const event: CabinetEvent = {
      id: `local-event-${operation.id}`,
      cabinetId: operation.cabinetId,
      keyId,
      actorId: operation.actorUserId,
      type: 'key_added',
      occurredAt,
      reversible: false,
      summaryData: { keyName: key.name, slotId: slot.id, position: slot.position },
    };
    const nextState = bumpLocalCabinet({
      ...state,
      slots: state.slots.map((candidate) => candidate.id === slot.id ? { ...candidate, keyId } : candidate),
      keys: uniqueById([key, ...state.keys]),
      events: uniqueById([event, ...state.events]),
    }, operation.cabinetId);
    return { state: nextState, key, event };
  }

  if (operation.type === 'rename_cabinet') {
    const cabinet = state.cabinets.find((candidate) => candidate.id === operation.cabinetId);
    if (!cabinet) throw new ApiError(404, 'CABINET_NOT_FOUND', '钥匙柜不存在');
    const nextState = bumpLocalCabinet({
      ...state,
      cabinets: state.cabinets.map((candidate) =>
        candidate.id === operation.cabinetId
          ? { ...candidate, name: operation.input.name }
          : candidate,
      ),
    }, operation.cabinetId);
    return {
      state: nextState,
      cabinet: nextState.cabinets.find((candidate) => candidate.id === operation.cabinetId),
    };
  }

  if (operation.type === 'delete_cabinet_keys') {
    const cabinet = state.cabinets.find((candidate) => candidate.id === operation.cabinetId);
    if (!cabinet) throw new ApiError(404, 'CABINET_NOT_FOUND', '钥匙柜不存在');
    if (state.loans.some((loan) => loan.cabinetId === operation.cabinetId && loan.status === 'active')) {
      throw new ApiError(409, 'ACTIVE_LOANS_BLOCK_CLEAR', '请先归还正在借用的钥匙');
    }
    const keyIds = new Set(state.keys.filter((key) => key.cabinetId === operation.cabinetId).map((key) => key.id));
    const nextState = bumpLocalCabinet({
      ...state,
      keys: state.keys.filter((key) => key.cabinetId !== operation.cabinetId),
      slots: state.slots.map((slot) => slot.cabinetId === operation.cabinetId ? { ...slot, keyId: null } : slot),
      loans: state.loans.filter((loan) => !keyIds.has(loan.keyId)),
    }, operation.cabinetId);
    return { state: nextState };
  }

  if (operation.type === 'delete_cabinet') {
    const cabinet = state.cabinets.find((candidate) => candidate.id === operation.cabinetId);
    if (!cabinet) throw new ApiError(404, 'CABINET_NOT_FOUND', '钥匙柜不存在');
    if (state.loans.some((loan) => loan.cabinetId === operation.cabinetId && loan.status === 'active')) {
      throw new ApiError(409, 'ACTIVE_LOANS_BLOCK_DELETE', '请先归还正在借用的钥匙');
    }
    const keyIds = new Set(state.keys.filter((key) => key.cabinetId === operation.cabinetId).map((key) => key.id));
    const nextState = {
      ...state,
      cabinets: state.cabinets.filter((candidate) => candidate.id !== operation.cabinetId),
      memberships: state.memberships.filter((membership) => membership.cabinetId !== operation.cabinetId),
      slots: state.slots.filter((slot) => slot.cabinetId !== operation.cabinetId),
      keys: state.keys.filter((key) => key.cabinetId !== operation.cabinetId),
      loans: state.loans.filter((loan) => loan.cabinetId !== operation.cabinetId && !keyIds.has(loan.keyId)),
      events: state.events.filter((event) => event.cabinetId !== operation.cabinetId),
      version: state.version + 1,
    };
    return { state: nextState };
  }

  const key = state.keys.find((candidate) => candidate.id === operation.keyId);
  if (!key) throw new ApiError(404, 'KEY_NOT_FOUND', '钥匙不存在');

  if (operation.type === 'update_key') {
    const nextKey = {
      ...key,
      ...(operation.input.name !== undefined ? { name: operation.input.name } : {}),
      ...(operation.input.note !== undefined ? { note: operation.input.note } : {}),
      updatedAt: occurredAt,
    };
    const nextState = bumpLocalCabinet({
      ...state,
      keys: state.keys.map((candidate) => candidate.id === key.id ? nextKey : candidate),
    }, operation.cabinetId);
    return { state: nextState, key: nextKey };
  }

  if (operation.type === 'delete_key') {
    const activeLoan = state.loans.find(
      (candidate) => candidate.keyId === key.id && candidate.status === 'active',
    );
    if (activeLoan) {
      throw new ApiError(409, 'ACTIVE_LOANS_BLOCK_CLEAR', '请先归还该钥匙');
    }
    const event: CabinetEvent = {
      id: `local-event-${operation.id}`,
      cabinetId: operation.cabinetId,
      keyId: key.id,
      actorId: operation.actorUserId,
      type: 'key_deleted',
      occurredAt,
      reversible: false,
      summaryData: { keyName: key.name, slotId: key.slotId },
    };
    const nextState = bumpLocalCabinet({
      ...state,
      keys: state.keys.filter((candidate) => candidate.id !== key.id),
      slots: state.slots.map((candidate) => candidate.id === key.slotId ? { ...candidate, keyId: null } : candidate),
      events: uniqueById([event, ...state.events]),
    }, operation.cabinetId);
    return { state: nextState, event };
  }

  if (operation.type === 'checkout') {
    if (key.status !== 'available') {
      throw new ApiError(409, 'KEY_NOT_AVAILABLE', '钥匙当前不可领取');
    }
    const event: CabinetEvent = {
      id: `local-event-${operation.id}`,
      cabinetId: operation.cabinetId,
      keyId: key.id,
      actorId: operation.actorUserId,
      type: 'checkout',
      occurredAt,
      reversible: false,
      relatedLoanId: localLoanId(operation.id),
      summaryData: {
        borrowerName: operation.input.borrowerName,
        keyName: key.name,
      },
    };
    const loan: Loan = {
      id: localLoanId(operation.id),
      cabinetId: operation.cabinetId,
      keyId: key.id,
      borrowerName: operation.input.borrowerName,
      borrowerContact: operation.input.borrowerContact,
      checkedOutAt: operation.input.checkedOutAt ?? occurredAt,
      expectedReturnAt: operation.input.expectedReturnAt,
      status: 'active',
      operatorId: operation.actorUserId,
      checkoutEventId: event.id,
    };
    const nextKey = { ...key, status: 'borrowed' as const, updatedAt: occurredAt };
    const nextState = bumpLocalCabinet({
      ...state,
      keys: state.keys.map((candidate) => candidate.id === key.id ? nextKey : candidate),
      loans: uniqueById([loan, ...state.loans]),
      events: uniqueById([event, ...state.events]),
    }, operation.cabinetId);
    return { state: nextState, key: nextKey, event };
  }

  const loan = state.loans.find(
    (candidate) => candidate.keyId === key.id && candidate.status === 'active' &&
      (operation.input.loanId === undefined || candidate.id === operation.input.loanId),
  );
  if (!loan) throw new ApiError(409, 'NO_ACTIVE_LOAN', '该钥匙没有正在进行的借用');
  const event: CabinetEvent = {
    id: `local-event-${operation.id}`,
    cabinetId: operation.cabinetId,
    keyId: key.id,
    actorId: operation.actorUserId,
    type: 'return',
    occurredAt,
    reversible: false,
    relatedLoanId: loan.id,
    summaryData: { keyName: key.name },
  };
  const returnedAt = operation.input.returnedAt ?? occurredAt;
  const nextLoan: Loan = {
    ...loan,
    status: 'returned',
    returnedAt,
    returnOperatorId: operation.actorUserId,
    returnEventId: event.id,
  };
  const nextKey = { ...key, status: 'available' as const, updatedAt: returnedAt };
  const nextState = bumpLocalCabinet({
    ...state,
    keys: state.keys.map((candidate) => candidate.id === key.id ? nextKey : candidate),
    loans: state.loans.map((candidate) => candidate.id === loan.id ? nextLoan : candidate),
    events: uniqueById([event, ...state.events]),
  }, operation.cabinetId);
  return { state: nextState, key: nextKey, event };
}

function projectPendingChanges(state: AppState, outbox: OfflineOperation[]): AppState {
  const blocked: OfflineOperation[] = [];
  let projected = state;
  for (const operation of outbox) {
    if (blocked.some(item => blocksOperation(item, operation))) continue;
    if (operation.status === 'conflict' || (operation.type === 'return' && !operation.input.loanId)) {
      blocked.push(operation);
      continue;
    }
    try {
      projected = applyOfflineOperation(projected, operation).state;
    } catch {
      // Refresh can arrive before the server accepts a pending change. Keep it queued.
      blocked.push(operation);
    }
  }
  return projected;
}

// Advance the server snapshot after each successful write. A later conflict
// must never undo earlier accepted edits when the follow-up read fails.
function confirmReplay(base: AppState, receipt: OfflineReceipt): AppState {
  if ('write' in receipt) return applyConfirmedKeyWrite(base, receipt.write);
  if ('key' in receipt) return applyConfirmedKeyWrite(base, { type: 'add', result: receipt });
  const operation = { ...receipt.operation, status: 'pending' as const };
  if ('loanId' in receipt) {
    return applyReceipt(projectPendingChanges(base, receipt.returned ? [operation, receipt.returned] : [operation]), receipt);
  }
  const projected = projectPendingChanges(base, [operation]);
  const version = receipt.cabinetVersion;
  if (version === undefined) return projected;
  const previousVersion = base.cabinets.find(cabinet => cabinet.id === operation.cabinetId)?.version ?? 0;
  return {
    ...projected,
    cabinets: projected.cabinets.map(cabinet => cabinet.id === operation.cabinetId
      ? { ...cabinet, version: Math.max(previousVersion, version) } : cabinet),
  };
}

export function AppProvider({ children }: PropsWithChildren) {
  const [state, setState] = useState<AppState>(emptyState);
  const stateRef = useRef(state);
  const tokenRef = useRef<string | null>(null);
  const lastSuccessfulRefreshAtRef = useRef(0);
  const latestRefreshPromiseRef = useRef<Promise<void> | null>(null);
  const hydratePromiseRef = useRef<Promise<void> | null>(null);
  const sessionRecoveryPromiseRef = useRef<Promise<void> | null>(null);
  const explicitAuthAttemptRef = useRef(0);
  const offlineOverrideRef = useRef(false);
  const connectionLossRevisionRef = useRef(0);
  const offlineModeRef = useRef(false);
  const offlineModeRevisionRef = useRef(0);
  const pendingRefreshCountRef = useRef(0);
  const refreshQueueRef = useRef<Promise<void>>(Promise.resolve());
  const offlineStorageQueueRef = useRef<Promise<void>>(Promise.resolve());
  const offlineSyncPromiseRef = useRef<Promise<unknown> | null>(null);
  const scheduledSync = useRef<{ token: string; dirty: boolean } | null>(null);
  const recoveringIds = useRef(new Set<string>());
  const resetPreviewCodes = useRef(new Map<string, string>());
  const locallyReadSupportAtRef = useRef(new Map<string, string>());

  const updateState = useCallback((update: (current: AppState) => AppState) => {
    const next = update(stateRef.current);
    stateRef.current = next;
    setState(next);
  }, []);

  const withOfflineStorage = useCallback(function serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = offlineStorageQueueRef.current.then(action);
    offlineStorageQueueRef.current = result.then(() => undefined, () => undefined);
    return result;
  }, []);

  const restoreOfflineWorkspace = useCallback(async (
    user: CurrentUserAccount,
    token: string,
    options: { canRestore?: () => boolean; refreshCached?: boolean } = {},
  ): Promise<void> => {
    const canRestore = () => tokenRef.current === token && options.canRestore?.() !== false;
    if (!canRestore()) return;
    const visible = stateRef.current;
    if (!options.refreshCached && visible.currentUserId === user.id && visible.sessionStatus === 'authenticated') {
      updateState((current) => ({
        ...current,
        currentUser: user,
        users: uniqueById([user, ...current.users]),
        online: false,
        workspaceRefreshing: false,
        now: new Date().toISOString(),
      }));
      return;
    }

    const [storedSnapshot, outbox, offlineMode] = await Promise.all([
      loadOfflineWorkspaceSnapshot(user.id).catch(() => null),
      loadOfflineOutbox(user.id).catch(() => []),
      loadOfflineMode(user.id).catch(() => false),
    ]);
    if (!canRestore()) return;
    const snapshot = storedSnapshot?.currentUserId === user.id && storedSnapshot.currentUser?.id === user.id
      ? storedSnapshot
      : null;
    offlineModeRef.current = offlineMode;
    const workspaceRefreshing = options.refreshCached === true && !offlineMode;
    const offlinePendingCount = outbox.filter((operation) => operation.status === 'pending').length;
    const offlineConflictCount = conflictRoots(outbox).length;
    updateState((current) => {
      const base = current.currentUserId === user.id ? current : emptyState();
      const restored = snapshot ? stateFromOfflineSnapshot(base, snapshot) : base;
      return {
        ...restored,
        hydrated: true,
        workspaceRefreshing,
        currentUserId: user.id,
        currentUser: user,
        sessionStatus: 'authenticated',
        online: workspaceRefreshing,
        offlineMode,
        offlineSyncStatus: offlineConflictCount > 0 ? 'conflict' : 'idle',
        offlineSnapshotAt: snapshot?.syncedAt ?? restored.offlineSnapshotAt,
        offlinePendingCount,
        offlineConflictCount,
        offlineRetryPending: offlinePendingCount > 0,
        now: new Date().toISOString(),
        users: uniqueById([user, ...restored.users]),
        version: restored.version + 1,
      };
    });
  }, [updateState]);

  const persistOfflineSnapshot = useCallback(async (nextState: AppState, userId: string) => {
    await saveOfflineWorkspaceSnapshot(
      userId,
      snapshotFromState(nextState, nextState.offlineSnapshotAt ?? nextState.now),
    ).catch(() => undefined);
  }, []);

  const persistRemoteSnapshot = useCallback(async (nextState: AppState, userId: string) => {
    const snapshot = snapshotFromState(
      nextState,
      nextState.offlineSnapshotAt ?? nextState.now,
    );
    await saveOfflineServerWorkspaceSnapshot(userId, snapshot).catch(() => undefined);
  }, []);

  const clearAuthentication = useCallback(async (expired = false, preserveOfflineChanges = expired) => {
    const previousUserId = stateRef.current.currentUserId;
    explicitAuthAttemptRef.current += 1;
    tokenRef.current = null;
    lastSuccessfulRefreshAtRef.current = 0;
    offlineOverrideRef.current = false;
    offlineModeRef.current = false;
    offlineModeRevisionRef.current += 1;
    locallyReadSupportAtRef.current.clear();
    await withOfflineStorage(async () => {
      if (tokenRef.current !== null) return;
      await clearSessionToken();
      await clearSessionUser();
      await clearRegisteredPushToken();
      if (previousUserId && !preserveOfflineChanges) {
        await clearOfflineWorkspace(previousUserId).catch(() => undefined);
      }
      updateState((current) => ({
        ...emptyState(),
        hydrated: true,
        online: current.online,
        sessionStatus: expired ? 'expired' : 'anonymous',
        version: current.version + 1,
      }));
    });
  }, [updateState, withOfflineStorage]);

  const loadWorkspace = useCallback(async (
    token: string,
    currentUser: CurrentUserAccount,
    options: { canRequest?: () => boolean; leaveOfflineMode?: boolean } = {},
  ) => {
    const connectionRevision = connectionLossRevisionRef.current;
    const canLoad = () => tokenRef.current === token && connectionLossRevisionRef.current === connectionRevision &&
      (options.canRequest?.() ?? !offlineModeRef.current);
    if (!canLoad()) return;
    let summaries;
    try {
      summaries = await backendApi.listCabinets(token);
    } catch (error) {
      if (!canLoad()) return;
      if (options.leaveOfflineMode || isSessionError(error)) throw error;
      await restoreOfflineWorkspace(currentUser, token, { canRestore: canLoad });
      return;
    }
    if (!canLoad()) return;

    const detailRequests = summaries.map(({ cabinet }) =>
      backendApi.getCabinet(token, cabinet.id),
    );
    const [detailResults, loansResult, eventsResult, feedbackResult] = await Promise.all([
      Promise.allSettled(detailRequests),
      backendApi.listLoans(token).then(
        (value) => ({ status: 'fulfilled', value }) as const,
        (reason: unknown) => ({ status: 'rejected', reason }) as const,
      ),
      backendApi.listEvents(token).then(
        (value) => ({ status: 'fulfilled', value }) as const,
        (reason: unknown) => ({ status: 'rejected', reason }) as const,
      ),
      backendApi.listFeedbackHistory(token).then(
        (value) => ({ status: 'fulfilled', value }) as const,
        (reason: unknown) => ({ status: 'rejected', reason }) as const,
      ),
    ]);
    if (!canLoad()) return;
    const failures = [
      ...detailResults.flatMap((result) => result.status === 'rejected' ? [result.reason] : []),
      ...(loansResult.status === 'rejected' ? [loansResult.reason] : []),
      ...(eventsResult.status === 'rejected' ? [eventsResult.reason] : []),
      ...(feedbackResult.status === 'rejected' ? [feedbackResult.reason] : []),
    ];
    const sessionFailure = failures.find(isSessionError);
    if (sessionFailure) throw sessionFailure;
    if (options.leaveOfflineMode && failures.length > 0) throw failures[0];

    const details = detailResults.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    );
    const cabinets = summaries.map(({ cabinet }, index) => {
      const result = detailResults[index];
      const detailCabinet = result?.status === 'fulfilled' ? result.value.cabinet : undefined;
      const version = detailCabinet?.version;
      return detailCabinet?.id === cabinet.id && typeof version === 'number' && version >= cabinet.version
        ? { ...detailCabinet, version }
        : cabinet;
    });
    const failedDetailCabinetIds = new Set(
      detailResults.flatMap((result, index) =>
        result.status === 'rejected' ? [summaries[index]!.cabinet.id] : [],
      ),
    );
    const previous = stateRef.current.currentUserId === currentUser.id ? stateRef.current : emptyState();
    const retainedMemberships = previous.memberships.filter((membership) =>
      failedDetailCabinetIds.has(membership.cabinetId),
    );
    const retainedMemberUsers = retainedMemberships.flatMap((membership) => {
      const user = previous.users.find((candidate) => candidate.id === membership.userId);
      return user ? [user] : [];
    });
    const memberships = [
      ...details.flatMap((detail) => detail.members.map(({ membership }) => membership)),
      ...retainedMemberships,
    ];
    const memberUsers = [
      ...details.flatMap((detail) => detail.members.map(({ user }) => user)),
      ...retainedMemberUsers,
    ];
    const currentCabinetIds = new Set(summaries.map(({ cabinet }) => cabinet.id));
    const activeLoansByCabinet = new Map(details.flatMap(({ activeLoans, cabinet }) =>
      Array.isArray(activeLoans) ? [[cabinet.id, activeLoans] as const] : [],
    ));
    const detailLoans = [...activeLoansByCabinet.values()].flat();
    const fallbackLoans = (loansResult.status === 'fulfilled' ? loansResult.value.items : previous.loans)
      .filter((loan) => currentCabinetIds.has(loan.cabinetId) &&
        (loan.status !== 'active' || !activeLoansByCabinet.has(loan.cabinetId)));
    // A confirmed return from the server takes precedence over an earlier active snapshot.
    const loans = uniqueById(loansResult.status === 'fulfilled'
      ? [...fallbackLoans, ...detailLoans]
      : [...detailLoans, ...fallbackLoans]);
    // A paginated history may omit an active loan when the cabinet detail fails.
    // Preserve it only until the server supplies that loan or its replacement.
    if (failedDetailCabinetIds.size) {
      for (const loan of previous.loans) {
        if (loan.status === 'active' && !loan.id.startsWith(LOCAL_LOAN_PREFIX) && failedDetailCabinetIds.has(loan.cabinetId) &&
          !loans.some(item => item.id === loan.id || (item.keyId === loan.keyId && item.status === 'active'))) {
          const event = eventsResult.status === 'fulfilled'
            ? eventsResult.value.items.find(item => item.type === 'checkout' && item.relatedLoanId === loan.id)
            : undefined;
          loans.push(event ? { ...loan, checkoutEventId: event.id } : loan);
        }
      }
    }
    const retainedQrs = previous.qrs;

    const refreshedAt = Date.now();
    const refreshedAtIso = new Date(refreshedAt).toISOString();
    await withOfflineStorage(async () => {
      if (!canLoad()) return;
      await saveSessionUser(currentUser).catch(() => undefined);
      const persistedOutbox = await loadOfflineOutbox(currentUser.id).catch(() => []);
      if (!canLoad()) return;
      if (options.leaveOfflineMode) {
        await saveOfflineMode(currentUser.id, false);
        if (!canLoad()) return;
        offlineModeRef.current = false;
        offlineModeRevisionRef.current += 1;
      }
      if (failures.length === 0) {
        lastSuccessfulRefreshAtRef.current = refreshedAt;
        offlineOverrideRef.current = false;
      }
      const persistedPendingCount = persistedOutbox.filter((operation) => operation.status === 'pending').length;
      const persistedConflictCount = conflictRoots(persistedOutbox).length;
      const current = stateRef.current;
      const serverState: AppState = {
        hydrated: true,
        workspaceRefreshing: false,
        currentUserId: currentUser.id,
        currentUser,
        sessionStatus: 'authenticated',
        online: failures.length === 0,
        offlineMode: offlineModeRef.current,
        offlineSyncStatus: persistedConflictCount > 0
          ? 'conflict'
          : current.offlineSyncStatus === 'success' && persistedPendingCount === 0
            ? 'success'
            : current.offlineSyncStatus === 'syncing' && persistedPendingCount > 0
              ? 'syncing'
              : 'idle',
        offlineSnapshotAt: failures.length === 0
          ? refreshedAtIso
          : current.offlineSnapshotAt,
        syncedIds: current.currentUserId === currentUser.id ? current.syncedIds : undefined,
        offlinePendingCount: persistedPendingCount,
        offlineConflictCount: persistedConflictCount,
        offlineRetryPending: current.offlineRetryPending,
        now: refreshedAtIso,
        version: current.version + 1,
        users: uniqueById([
          currentUser,
          ...memberUsers,
          ...(eventsResult.status === 'fulfilled' ? eventsResult.value.actors : []),
        ]),
        skus: uniqueById(summaries.map(({ sku }) => sku)),
        qrs: retainedQrs,
        cabinets,
        memberships: uniqueById(memberships),
        slots: uniqueById([
          ...details.flatMap((detail) => detail.slots),
          ...previous.slots.filter((slot) => failedDetailCabinetIds.has(slot.cabinetId)),
        ]),
        keys: uniqueById([
          ...details.flatMap((detail) => detail.keys),
          ...previous.keys.filter((key) => failedDetailCabinetIds.has(key.cabinetId)),
        ]),
        loans,
        events: eventsResult.status === 'fulfilled'
          ? eventsResult.value.items
          : previous.events.filter((event) => currentCabinetIds.has(event.cabinetId)),
        feedbackThreads: (feedbackResult.status === 'fulfilled'
          ? feedbackResult.value.items
          : previous.feedbackThreads).map((thread) => {
          const locallyReadAt = locallyReadSupportAtRef.current.get(thread.id);
          if (
            locallyReadAt &&
            thread.latestSupportMessageAt &&
            Date.parse(thread.latestSupportMessageAt) <= Date.parse(locallyReadAt)
          ) {
            return { ...thread, unreadMessageCount: 0 };
          }
          if (locallyReadAt && thread.latestSupportMessageAt) {
            locallyReadSupportAtRef.current.delete(thread.id);
          }
          return thread;
        }),
      };
      const nextState = projectPendingChanges(serverState, persistedOutbox);
      updateState(() => nextState);
      if (failures.length === 0) await persistRemoteSnapshot(serverState, currentUser.id);
      await persistOfflineSnapshot(nextState, currentUser.id);
    });
  }, [persistOfflineSnapshot, persistRemoteSnapshot, restoreOfflineWorkspace, updateState, withOfflineStorage]);

  const handleAuthorizedError = useCallback(async (error: unknown) => {
    if (isSessionError(error)) {
      await clearAuthentication(true);
    } else if (isNetworkApiError(error)) {
      updateState((current) => ({ ...current, online: false, workspaceRefreshing: false, now: new Date().toISOString() }));
    }
    throw error;
  }, [clearAuthentication, updateState]);

  const requireToken = useCallback(() => {
    if (offlineOverrideRef.current || offlineModeRef.current) {
      throw new ApiError(0, 'OFFLINE', '网络不可用');
    }
    if (!tokenRef.current) {
      throw new ApiError(401, 'SESSION_REQUIRED', '请先登录');
    }
    return tokenRef.current;
  }, []);

  const enqueueOfflineOperation = useCallback((
    operation: OfflineOperation,
    options: { startedInOnlineMode?: boolean; connectionFailed?: boolean; token?: string } = {},
  ) => {
    const token = options.token ?? tokenRef.current;
    const userId = operation.actorUserId;
    const assertSession = () => {
      if (!token || tokenRef.current !== token || stateRef.current.currentUserId !== userId ||
        stateRef.current.sessionStatus !== 'authenticated') {
        throw new ApiError(401, 'SESSION_EXPIRED', '登录已失效');
      }
    };

    return withOfflineStorage(async () => {
      assertSession();
      const outbox = await loadOfflineOutbox(userId);
      assertSession();
      const current = stateRef.current;
      const allowShared = options.startedInOnlineMode === true &&
        (operation.type === 'add_key' || operation.type === 'checkout' || operation.type === 'return');
      if (!isOfflineWriteAllowed(current, operation.cabinetId, userId, allowShared)) {
        throw new ApiError(0, 'OFFLINE_MULTI_USER_WRITE_BLOCKED', '多人柜体离线时不能修改');
      }
      const validated = validateOfflineOperation(resolveOperationIds(operation, current.syncedIds));
      if (outbox.some(item => item.id === validated.id)) {
        throw new ApiError(409, 'REQUEST_IN_PROGRESS', '操作已在队列中');
      }
      const applied = applyOfflineOperation(current, validated);
      const nextOutbox = [...outbox, validated];
      await saveOfflineOutbox(userId, nextOutbox);
      assertSession();
      // A mode switch can happen while AsyncStorage is saving an earlier operation.
      const latest = stateRef.current;
      const nextState = {
        ...applied.state,
        offlineMode: latest.offlineMode,
        online: options.connectionFailed ? false : latest.online,
        workspaceRefreshing: !options.connectionFailed && latest.workspaceRefreshing,
        offlineSyncStatus: latest.offlineSyncStatus,
        offlinePendingCount: nextOutbox.filter((candidate) => candidate.status === 'pending').length,
        offlineConflictCount: conflictRoots(nextOutbox).length,
        offlineRetryPending: true,
        now: new Date().toISOString(),
      };
      updateState(() => nextState);
      await persistOfflineSnapshot(nextState, userId);
      return applied;
    });
  }, [persistOfflineSnapshot, updateState, withOfflineStorage]);

  const flushOfflineQueue = useCallback(async (
    token: string,
    userId: string,
    canRequest?: () => boolean,
    onlyId?: string,
  ): Promise<unknown> => {
    const canFlush = () => tokenRef.current === token && (canRequest?.() ?? !offlineModeRef.current);
    if (offlineSyncPromiseRef.current) return offlineSyncPromiseRef.current;
    if (!canFlush()) return;

    const operation = (async () => {
      const [outbox, snapshot] = await withOfflineStorage(async () => {
        const [all, snapshot] = await Promise.all([
          loadOfflineOutbox(userId),
          loadOfflineWorkspaceSnapshot(userId),
        ]);
        const items = all.filter(op => op.actorUserId === userId);
        recoveringIds.current = new Set(items.filter(op => op.status === 'conflict' &&
          (!onlyId || onlyId === op.id) && shouldReplay(op)).map(op => op.id));
        return [items, snapshot] as const;
      });
      if (!canFlush()) return;
      const legacyReturnLoanIds = new Map<string, string>();
      for (const event of snapshot?.events ?? []) {
        if (event.type === 'return' && event.relatedLoanId && event.id.startsWith('local-event-')) {
          legacyReturnLoanIds.set(event.id.slice('local-event-'.length), event.relatedLoanId);
        }
      }

      let previous = new Map(outbox.map(op => [op.id, op]));
      if (outbox.some(({ status }) => status === 'pending')) {
        updateState((current) => ({ ...current, offlineSyncStatus: 'syncing' }));
      }
      const result = await replayOfflineOperations({
        operations: outbox,
        onlyId,
        api: backendApi,
        token,
        shouldContinue: canFlush,
        legacyReturnLoanIds,
        persist: (remaining, receipt) => withOfflineStorage(async () => {
          if (tokenRef.current !== token) throw new ApiError(401, 'SESSION_EXPIRED', '登录已失效');
          const running = new Map(remaining.map(pending => [pending.id, pending]));
          const latest = await loadOfflineOutbox(userId);
          const next = mergeReplayQueue(latest, previous, running, receipt);
          const rejected = next.find(op => op.status === 'conflict' && previous.get(op.id)?.status === 'pending');
          await saveOfflineOutbox(userId, next);
          previous = running;
          if ((!receipt && !rejected) || tokenRef.current !== token || stateRef.current.currentUserId !== userId) return;

          // Rebuild a rejected projection even if the next network read fails.
          const snapshot = await loadOfflineServerWorkspaceSnapshot(userId).catch(() => null);
          if (tokenRef.current !== token) return;
          const current = stateRef.current;
          const base = snapshot?.currentUserId === userId && snapshot.currentUser?.id === userId
            ? stateFromOfflineSnapshot(current, snapshot) : null;
          if (!receipt) {
            if (rejected && base?.cabinets.some(c => c.id === rejected.cabinetId)) {
              const visible = replaceCabinetProjection(current, projectPendingChanges(base, next), rejected.cabinetId);
              updateState(() => visible);
              await persistOfflineSnapshot(visible, userId);
            }
            return;
          }
          const visible = applyReceipt(current, receipt);
          if (visible !== current) {
            updateState(() => visible);
            await persistOfflineSnapshot(visible, userId);
          }
          if (base) await persistRemoteSnapshot(confirmReplay(base, receipt), userId);
        }),
      });
      await withOfflineStorage(async () => {
        if (tokenRef.current !== token) return;
        const latest = await loadOfflineOutbox(userId);
        const conflictCount = conflictRoots(latest).length;
        const hasNewWrites = latest.some(op => op.actorUserId === userId && op.status === 'pending' &&
          (onlyId !== undefined || previous.get(op.id)?.status !== 'pending'));
        updateState((current) => ({
          ...current,
          offlinePendingCount: latest.filter(op => op.status === 'pending').length,
          offlineConflictCount: conflictCount,
          offlineRetryPending: result.retryPending || hasNewWrites,
          offlineSyncStatus: conflictCount > 0 ? 'conflict' : result.hadProgress && latest.length === 0 ? 'success' : 'idle',
        }));
      });
      return result.retryError;
    })();
    offlineSyncPromiseRef.current = operation;
    try {
      return await operation;
    } finally {
      if (offlineSyncPromiseRef.current === operation) {
        offlineSyncPromiseRef.current = null;
        recoveringIds.current.clear();
      }
    }
  }, [persistOfflineSnapshot, persistRemoteSnapshot, updateState, withOfflineStorage]);

  const performRefresh = useCallback(async (options: RefreshOptions, modeRevision: number) => {
    const token = tokenRef.current;
    const connectionRevision = connectionLossRevisionRef.current;
    const canRequest = () => offlineModeRevisionRef.current === modeRevision && connectionLossRevisionRef.current === connectionRevision &&
      tokenRef.current === token && (!offlineModeRef.current || options.leaveOfflineMode === true);
    if (!canRequest()) return;
    if (!token) throw new ApiError(401, 'SESSION_REQUIRED', '请先登录');
    try {
      const { user } = await backendApi.session(token);
      if (!canRequest()) return;
      const retryError = await flushOfflineQueue(token, user.id, canRequest);
      if (!canRequest()) return;
      if (options.leaveOfflineMode && retryError !== undefined) throw retryError;
      await loadWorkspace(token, await withLocalProfileAvatar(user), {
        canRequest,
        leaveOfflineMode: options.leaveOfflineMode,
      });
    } catch (error) {
      if (canRequest()) await handleAuthorizedError(error);
    }
  }, [flushOfflineQueue, handleAuthorizedError, loadWorkspace]);

  const enqueueRefresh = useCallback((run: () => Promise<void>) => {
    pendingRefreshCountRef.current += 1;
    const operation = refreshQueueRef.current
      .catch(() => undefined)
      .then(run);

    latestRefreshPromiseRef.current = operation;
    refreshQueueRef.current = operation.then(
      () => undefined,
      () => undefined,
    );
    void operation.then(
      () => {
        pendingRefreshCountRef.current -= 1;
        if (latestRefreshPromiseRef.current === operation) {
          latestRefreshPromiseRef.current = null;
        }
      },
      () => {
        pendingRefreshCountRef.current -= 1;
        if (latestRefreshPromiseRef.current === operation) {
          latestRefreshPromiseRef.current = null;
        }
      },
    );

    return operation;
  }, []);

  // Serialize sends with workspace reads, but never hold the local storage lock
  // across a network call. A second write can finish locally during either phase.
  const saveKeyWork = useCallback(async (
    operation: OfflineOperation,
    startedInOnlineMode: boolean,
  ) => {
    const token = tokenRef.current;
    const applied = await enqueueOfflineOperation(operation, { startedInOnlineMode });
    const revision = offlineModeRevisionRef.current;
    const connection = connectionLossRevisionRef.current;
    const canSend = () => tokenRef.current === token && stateRef.current.currentUserId === operation.actorUserId &&
      !offlineModeRef.current && !offlineOverrideRef.current && stateRef.current.online &&
      revision === offlineModeRevisionRef.current && connection === connectionLossRevisionRef.current;
    if (!token || !startedInOnlineMode || !canSend()) return applied;
    if (scheduledSync.current?.token === token) {
      scheduledSync.current.dirty = true;
      return applied;
    }
    const task = { token, dirty: false };
    scheduledSync.current = task;
    const recovery = explicitAuthAttemptRef.current === 0 ? sessionRecoveryPromiseRef.current : null;
    void enqueueRefresh(async () => {
      try {
        await recovery;
        const user = stateRef.current.currentUser;
        if (!user || !canSend() || !stateRef.current.offlineRetryPending) return;
        do {
          task.dirty = false;
          const error = await flushOfflineQueue(token, user.id, canSend);
          if (!canSend()) return;
          if (error) throw error;
        } while (task.dirty);
        // Writes during the refresh need a new pass after this read finishes.
        if (scheduledSync.current === task) scheduledSync.current = null;
        await loadWorkspace(token, user, { canRequest: canSend });
      } catch (error) {
        if (canSend()) {
          updateState(current => ({ ...current, offlineSyncStatus: current.offlineConflictCount ? 'conflict' : 'idle' }));
          await handleAuthorizedError(error);
        }
      } finally {
        if (scheduledSync.current === task) scheduledSync.current = null;
      }
    }).catch(() => {
      // The durable queue and NetworkRecovery own retries after a failed send.
    });
    return applied;
  }, [enqueueOfflineOperation, enqueueRefresh, flushOfflineQueue, handleAuthorizedError, loadWorkspace, updateState]);

  const refresh = useCallback((options: RefreshOptions = {}) => {
    if (offlineModeRef.current && !options.leaveOfflineMode) return Promise.resolve();
    const modeRevision = offlineModeRevisionRef.current;
    const recovery = explicitAuthAttemptRef.current === 0 && !options.leaveOfflineMode
      ? sessionRecoveryPromiseRef.current
      : null;
    return enqueueRefresh(async () => {
      await recovery;
      await performRefresh(options, modeRevision);
    });
  }, [enqueueRefresh, performRefresh]);

  const refreshAfterConfirmedWrite = useCallback(async (
    token: string,
    userId: string | null,
    write: ConfirmedKeyWrite,
  ) => {
    const isCurrentSession = () => tokenRef.current === token &&
      stateRef.current.currentUserId === userId && stateRef.current.sessionStatus === 'authenticated';
    if (!userId || !isCurrentSession()) return;
    const modeRevision = offlineModeRevisionRef.current;
    const recovery = explicitAuthAttemptRef.current === 0 ? sessionRecoveryPromiseRef.current : null;

    const cacheReceipt = () => withOfflineStorage(async () => {
      if (!isCurrentSession()) return;
      const [snapshot, outbox] = await Promise.all([
        loadOfflineServerWorkspaceSnapshot(userId).catch(() => null),
        loadOfflineOutbox(userId).catch(() => []),
      ]);
      if (!isCurrentSession()) return;

      const current = stateRef.current;
      const { cabinetId } = write.result.key;
      const previousServer = snapshot?.currentUserId === userId && snapshot.currentUser?.id === userId
        ? stateFromOfflineSnapshot(current, snapshot)
        : null;
      const confirmedServer = previousServer ? applyConfirmedKeyWrite(previousServer, write) : null;
      const cabinetQueue = outbox.filter((operation) => operation.cabinetId === cabinetId);
      let nextState = applyConfirmedKeyWrite(current, write);

      if (previousServer && confirmedServer && confirmedServer !== previousServer && cabinetQueue.length) {
        const previousProjection = projectPendingChanges(previousServer, cabinetQueue);
        const projectedVersion = previousProjection.cabinets.find((cabinet) => cabinet.id === cabinetId)?.version;
        const visibleVersion = current.cabinets.find((cabinet) => cabinet.id === cabinetId)?.version;
        if (visibleVersion === projectedVersion) {
          // Reapply local work to the acknowledged state for this cabinet only.
          const projection = projectPendingChanges(confirmedServer, cabinetQueue);
          nextState = replaceCabinetProjection(current, projection, cabinetId);
        }
      }
      if (nextState !== current) updateState(() => nextState);
      if (confirmedServer && confirmedServer !== previousServer) await persistRemoteSnapshot(confirmedServer, userId);
      if (nextState !== current) await persistOfflineSnapshot(nextState, userId);
    });

    await enqueueRefresh(async () => {
      await recovery;
      if (!isCurrentSession()) return;
      await cacheReceipt();
      if (!isCurrentSession()) return;
      try {
        await performRefresh({}, modeRevision);
      } catch {
        // The server has confirmed the write. Keep its local result if refresh fails.
        return;
      }
      // The paginated histories can omit the receipt if another workspace read failed.
      if (!stateRef.current.online) await cacheReceipt();
    });
  }, [enqueueRefresh, performRefresh, persistOfflineSnapshot, persistRemoteSnapshot, updateState, withOfflineStorage]);

  const refreshIfStale = useCallback((input: { staleAfterMs?: number } = {}) => {
    if (offlineModeRef.current) return Promise.resolve();
    if (hydratePromiseRef.current) return hydratePromiseRef.current;
    if (explicitAuthAttemptRef.current === 0 && sessionRecoveryPromiseRef.current) {
      return sessionRecoveryPromiseRef.current;
    }
    if (pendingRefreshCountRef.current > 0 && latestRefreshPromiseRef.current) {
      return latestRefreshPromiseRef.current;
    }
    if (stateRef.current.workspaceRefreshing) return Promise.resolve();

    const staleAfterMs = Math.max(0, input.staleAfterMs ?? 0);
    if (Date.now() - lastSuccessfulRefreshAtRef.current < staleAfterMs) {
      return Promise.resolve();
    }

    return refresh();
  }, [refresh]);

  const hydrate = useCallback(() => {
    if (offlineModeRef.current || explicitAuthAttemptRef.current > 0 || sessionRecoveryPromiseRef.current) {
      return Promise.resolve();
    }
    if (hydratePromiseRef.current) return hydratePromiseRef.current;

    const operation = (async () => {
      let restoringToken = tokenRef.current;
      const modeRevision = offlineModeRevisionRef.current;
      const canRestore = () => tokenRef.current === restoringToken &&
        offlineModeRevisionRef.current === modeRevision && explicitAuthAttemptRef.current === 0;
      try {
        const [token, cachedUser] = await Promise.all([
          loadSessionToken(),
          loadSessionUser().catch(() => null),
        ]);
        if (!canRestore()) return;
        if (!token) {
          await withOfflineStorage(async () => {
            if (!canRestore()) return;
            await clearSessionUser().catch(() => undefined);
            if (!canRestore()) return;
            updateState((current) => ({ ...current, hydrated: true, online: true, sessionStatus: 'anonymous' }));
          });
          return;
        }
        tokenRef.current = token;
        restoringToken = token;
        if (cachedUser) {
          await restoreOfflineWorkspace(cachedUser, token, { canRestore, refreshCached: true });
        } else {
          updateState((current) => ({ ...current, hydrated: true, sessionStatus: 'anonymous' }));
        }
        if (!canRestore() || offlineModeRef.current) return;

        const recovery = (async () => {
          let currentUser = cachedUser;
          try {
            const { user } = await backendApi.session(token, SESSION_RESTORE_TIMEOUT_MS);
            if (!canRestore()) return;
            if (cachedUser && user.id !== cachedUser.id) {
              await clearAuthentication(false, true);
              return;
            }
            currentUser = await withLocalProfileAvatar(user).catch(() => user);
            if (!canRestore()) return;
            if (!cachedUser) {
              const verifiedUser = currentUser;
              await withOfflineStorage(async () => {
                if (canRestore()) await saveSessionUser(verifiedUser).catch(() => undefined);
              });
              await restoreOfflineWorkspace(currentUser, token, { canRestore, refreshCached: true });
            }
            if (!canRestore() || offlineModeRef.current) return;
            await flushOfflineQueue(token, user.id, canRestore);
            await loadWorkspace(token, currentUser, { canRequest: canRestore });
          } catch (error) {
            if (!canRestore()) return;
            if (isSessionError(error)) {
              await clearAuthentication(false, true);
            } else if (currentUser) {
              await restoreOfflineWorkspace(currentUser, token, { canRestore });
            } else {
              updateState((current) => ({ ...current, online: false }));
            }
          }
        })();
        sessionRecoveryPromiseRef.current = recovery;
        const releaseRecovery = () => {
          if (sessionRecoveryPromiseRef.current === recovery) sessionRecoveryPromiseRef.current = null;
        };
        void recovery.then(releaseRecovery, releaseRecovery);
      } catch {
        if (!canRestore()) return;
        updateState((current) => ({ ...current, hydrated: true, online: false, sessionStatus: 'anonymous' }));
      }
    })();

    hydratePromiseRef.current = operation;
    const release = () => {
      if (hydratePromiseRef.current === operation) hydratePromiseRef.current = null;
    };
    void operation.then(release, release);
    return operation;
  }, [clearAuthentication, flushOfflineQueue, loadWorkspace, restoreOfflineWorkspace, updateState, withOfflineStorage]);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const persistSignedInSession = useCallback((token: string, user: CurrentUserAccount, authAttempt: number) =>
    withOfflineStorage(async () => {
      const isCurrent = () => explicitAuthAttemptRef.current === authAttempt;
      if (!isCurrent()) return false;
      // Clear the identity before rotating the token so a partial write cannot
      // pair a new account's token with the previous account's cached identity.
      await clearSessionUser();
      if (!isCurrent()) return false;
      await saveSessionToken(token);
      if (!isCurrent()) {
        await clearSessionToken();
        return false;
      }
      tokenRef.current = token;
      offlineModeRef.current = false;
      offlineOverrideRef.current = false;
      offlineModeRevisionRef.current += 1;
      lastSuccessfulRefreshAtRef.current = 0;
      await saveSessionUser(user).catch(() => undefined);
      return isCurrent();
    }), [withOfflineStorage]);

  const updateSessionUser = useCallback((token: string, user: CurrentUserAccount) =>
    withOfflineStorage(async () => {
      if (tokenRef.current !== token) return;
      await saveSessionUser(user).catch(() => undefined);
      if (tokenRef.current !== token) return;
      updateState((current) => ({
        ...current,
        currentUser: user,
        users: uniqueById([user, ...current.users]),
        version: current.version + 1,
      }));
    }), [updateState, withOfflineStorage]);

  const actions = useMemo<AppActions>(() => ({
    hydrate,
    refresh,
    refreshIfStale,
    async setOfflineMode({ enabled }) {
      const { currentUserId: userId, online } = stateRef.current;
      const token = tokenRef.current;
      if (!userId || !token) throw new ApiError(401, 'SESSION_REQUIRED', '请先登录');
      if (!enabled) {
        await refresh({ leaveOfflineMode: offlineModeRef.current });
        return;
      }

      const previousMode = offlineModeRef.current;
      const modeRevision = ++offlineModeRevisionRef.current;
      const isCurrent = () => tokenRef.current === token &&
        offlineModeRevisionRef.current === modeRevision;
      offlineModeRef.current = true;
      updateState((current) => ({ ...current, workspaceRefreshing: false, offlineMode: true, online: false }));
      try {
        await withOfflineStorage(async () => {
          if (isCurrent()) await saveOfflineMode(userId, true);
        });
      } catch (error) {
        if (isCurrent()) {
          offlineModeRef.current = previousMode;
          updateState((current) => ({ ...current, offlineMode: previousMode, online }));
        }
        throw error;
      }
    },
    async listOfflineConflicts() {
      const userId = stateRef.current.currentUserId;
      if (!userId) return [];
      return withOfflineStorage(async () => {
        const outbox = await loadOfflineOutbox(userId);
        const current = stateRef.current;
        if (current.currentUserId !== userId) return [];
        return describeConflicts(outbox.filter(op => op.actorUserId === userId), current);
      });
    },
    async resolveOfflineConflict(id, resolution) {
      const token = tokenRef.current;
      const userId = stateRef.current.currentUserId;
      if (!token || !userId) return 'stale';
      const isCurrent = () => tokenRef.current === token && stateRef.current.currentUserId === userId;
      const saved = await withOfflineStorage(async () => {
        const outbox = await loadOfflineOutbox(userId);
        const selected = outbox.find(op => op.id === id);
        if (!isCurrent() || !selected || selected.actorUserId !== userId || recoveringIds.current.has(id)) return false;
        const next = resolveConflict(outbox, id, resolution, stateRef.current);
        if (!next) return false;
        const returned = pairedReturn(selected, next);
        const remaining = next.map(op => op.id === id || op === returned ? validateOfflineOperation(op) : op);
        const snapshot = await loadOfflineServerWorkspaceSnapshot(userId).catch(() => null);
        if (!isCurrent()) return false;
        await saveOfflineOutbox(userId, remaining);
        if (!isCurrent()) return false;
        const current = stateRef.current;
        const conflictCount = conflictRoots(remaining).length;
        const pendingCount = remaining.filter(op => op.status === 'pending').length;
        const projected = snapshot?.currentUserId === userId && snapshot.cabinets.some(c => c.id === selected.cabinetId)
          ? replaceCabinetProjection(current, projectPendingChanges(stateFromOfflineSnapshot(current, snapshot), remaining), selected.cabinetId)
          : current;
        const nextState: AppState = {
          ...projected,
          offlinePendingCount: pendingCount,
          offlineConflictCount: conflictCount,
          offlineRetryPending: pendingCount > 0,
          offlineSyncStatus: conflictCount ? 'conflict' : 'idle',
          now: new Date().toISOString(),
        };
        updateState(() => nextState);
        await persistOfflineSnapshot(nextState, userId);
        return true;
      });
      if (!saved || !isCurrent()) return 'stale';
      const canSend = () => isCurrent() && !offlineModeRef.current && !offlineOverrideRef.current;
      if (!canSend() || resolution.type === 'discard' || offlineSyncPromiseRef.current) {
        if (canSend()) void refresh().catch(() => undefined);
        return resolution.type === 'discard' ? 'resolved' : 'pending';
      }

      // Wait for just this receipt, never for a full workspace reload. The durable
      // pending operation can finish in the background on a slow connection.
      const send = async () => {
        try {
          const error = await flushOfflineQueue(token, userId, canSend, id);
          if (!isCurrent()) return 'stale' as const;
          if (error) return 'pending' as const;
          const latest = await withOfflineStorage(() => loadOfflineOutbox(userId));
          if (!isCurrent()) return 'stale' as const;
          const status = latest.find(op => op.id === id)?.status;
          if (canSend()) void refresh().catch(() => undefined);
          return status ?? 'resolved' as const;
        } catch (error) {
          if (isCurrent()) await handleAuthorizedError(error);
          return 'stale' as const;
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<'pending'>(resolve => { timer = setTimeout(() => resolve('pending'), 1500); });
      return Promise.race([send(), slow]).finally(() => clearTimeout(timer));
    },
    async signIn(input) {
      const authAttempt = ++explicitAuthAttemptRef.current;
      const result = await backendApi.signIn(input);
      const user = await withLocalProfileAvatar(result.user);
      const token = result.session.token;
      if (!await persistSignedInSession(token, user, authAttempt)) {
        throw new ApiError(401, 'SESSION_REQUIRED', '请先登录');
      }
      const modeRevision = offlineModeRevisionRef.current;
      const canRestore = () => tokenRef.current === token &&
        offlineModeRevisionRef.current === modeRevision && explicitAuthAttemptRef.current === authAttempt;
      await restoreOfflineWorkspace(user, token, { canRestore, refreshCached: true });
      if (explicitAuthAttemptRef.current !== authAttempt) {
        throw new ApiError(401, 'SESSION_REQUIRED', '请先登录');
      }
      if (!canRestore() || offlineModeRef.current) return user;

      const canRequest = () => canRestore() && !offlineModeRef.current;
      const loadSignedInWorkspace = async () => {
        if (!canRequest()) return;
        try {
          await flushOfflineQueue(token, user.id, canRequest);
          await loadWorkspace(token, user, { canRequest });
        } catch (error) {
          if (canRequest()) {
            updateState((current) => ({ ...current, workspaceRefreshing: false }));
            await handleAuthorizedError(error);
          }
        }
      };
      void enqueueRefresh(loadSignedInWorkspace).catch(() => undefined);
      return user;
    },
    async register(input) {
      const authAttempt = ++explicitAuthAttemptRef.current;
      const result = await backendApi.register(input);
      const user = await withLocalProfileAvatar(result.user);
      if (!await persistSignedInSession(result.session.token, user, authAttempt)) {
        throw new ApiError(401, 'SESSION_REQUIRED', '请先登录');
      }
      await loadWorkspace(result.session.token, user);
      return user;
    },
    async signOut() {
      const authAttempt = ++explicitAuthAttemptRef.current;
      const token = tokenRef.current;
      try {
        if (token && stateRef.current.online) {
          const pushToken = await loadRegisteredPushToken().catch(() => null);
          if (pushToken) {
            await backendApi.unregisterPushToken(token, pushToken).catch(() => undefined);
          }
          await backendApi.signOut(token);
        }
      } finally {
        if (tokenRef.current === token && explicitAuthAttemptRef.current === authAttempt) await clearAuthentication(false);
      }
    },
    async markHomeGuidePrompted() {
      const token = requireToken();
      try {
        const remoteUser = await backendApi.markHomeGuidePrompted(token, {
          requestId: 'home-guide-prompted',
        });
        const user = await withLocalProfileAvatar(remoteUser);
        await updateSessionUser(token, user);
        return user;
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async requestPasswordReset({ email }) {
      const result = await backendApi.requestPasswordReset(email);
      if (result.previewCode) resetPreviewCodes.current.set(result.challengeId, result.previewCode);
      return { challengeId: result.challengeId };
    },
    async getPasswordResetPreview({ challengeId }) {
      const code = resetPreviewCodes.current.get(challengeId);
      if (!code) throw new ApiError(404, 'RESET_PREVIEW_UNAVAILABLE', '本地验证码预览未启用');
      return { code };
    },
    async verifyReset({ challengeId, code }) {
      const result = await backendApi.verifyPasswordReset(challengeId, code);
      return { resetToken: result.resetToken };
    },
    async resetPassword({ resetToken, newPassword }) {
      await backendApi.completePasswordReset(resetToken, newPassword);
      resetPreviewCodes.current.clear();
    },
    async updateProfile(input) {
      const token = requireToken();
      try {
        const { avatarUri, ...profileInput } = input;
        const remoteUser = await backendApi.updateProfile(token, {
          ...profileInput,
          // Clear device-local paths left by older app versions.
          avatarUri: null,
        });
        const localAvatarUri = avatarUri === undefined
          ? await loadLocalProfileAvatar(remoteUser.id)
          : avatarUri === null
            ? await removeLocalProfileAvatar(remoteUser.id).then(() => undefined)
            : await saveLocalProfileAvatar(remoteUser.id, avatarUri);
        const { avatarUri: _remoteAvatarUri, ...userWithoutAvatar } = remoteUser;
        const user = localAvatarUri
          ? { ...userWithoutAvatar, avatarUri: localAvatarUri }
          : userWithoutAvatar;
        await updateSessionUser(token, user);
        return user;
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async updateEmail(input) {
      const token = requireToken();
      try {
        const remoteUser = await backendApi.updateEmail(token, input);
        const user = await withLocalProfileAvatar(remoteUser);
        await updateSessionUser(token, user);
        return user;
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async changePassword(input) {
      const token = requireToken();
      try {
        await backendApi.changePassword(token, input);
      } catch (error) {
        await handleAuthorizedError(error);
      }
    },
    async deleteAccount(input = {}) {
      const token = requireToken();
      try {
        await backendApi.deleteAccount(token, input);
        if (stateRef.current.currentUserId) {
          await removeLocalProfileAvatar(stateRef.current.currentUserId).catch(() => undefined);
        }
        await clearAuthentication(false);
      } catch (error) {
        await handleAuthorizedError(error);
      }
    },
    async registerPushToken(input) {
      const token = requireToken();
      try {
        await backendApi.registerPushToken(token, input);
      } catch (error) {
        await handleAuthorizedError(error);
      }
    },
    async unregisterPushToken(input) {
      const token = requireToken();
      try {
        await backendApi.unregisterPushToken(token, input);
      } catch (error) {
        await handleAuthorizedError(error);
      }
    },
    async submitFeedback(input) {
      const token = requireToken();
      try {
        const result = await backendApi.submitFeedback(token, input);
        const { messages: _messages, ...summary } = result.thread;
        updateState((current) => ({
          ...current,
          feedbackThreads: uniqueById([summary, ...current.feedbackThreads]),
          version: current.version + 1,
        }));
        return { submissionId: result.submissionId, submittedAt: result.submittedAt };
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async listFeedbackHistory() {
      const token = requireToken();
      try {
        const result = await backendApi.listFeedbackHistory(token);
        updateState((current) => ({
          ...current,
          feedbackThreads: result.items,
          version: current.version + 1,
        }));
        return result.items;
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async getFeedbackThread({ feedbackId }) {
      const token = requireToken();
      try {
        return await backendApi.getFeedbackThread(token, feedbackId);
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async replyToFeedback({ feedbackId, content }) {
      const token = requireToken();
      try {
        const { thread } = await backendApi.replyToFeedback(token, feedbackId, content);
        const { messages: _messages, ...summary } = thread;
        updateState((current) => ({
          ...current,
          feedbackThreads: uniqueById([summary, ...current.feedbackThreads]),
          version: current.version + 1,
        }));
        return thread;
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async markFeedbackThreadRead({ feedbackId }) {
      const token = requireToken();
      const currentThread = stateRef.current.feedbackThreads.find(
        (thread) => thread.id === feedbackId,
      );
      const locallyReadAt = currentThread?.latestSupportMessageAt ?? new Date().toISOString();
      const previousUnreadCount = currentThread?.unreadMessageCount ?? 0;
      locallyReadSupportAtRef.current.set(feedbackId, locallyReadAt);
      updateState((current) => ({
        ...current,
        feedbackThreads: current.feedbackThreads.map((thread) =>
          thread.id === feedbackId ? { ...thread, unreadMessageCount: 0 } : thread
        ),
        version: current.version + 1,
      }));
      try {
        await backendApi.markFeedbackThreadRead(token, feedbackId);
      } catch (error) {
        if (locallyReadSupportAtRef.current.get(feedbackId) === locallyReadAt) {
          locallyReadSupportAtRef.current.delete(feedbackId);
        }
        updateState((current) => ({
          ...current,
          feedbackThreads: current.feedbackThreads.map((thread) =>
            thread.id === feedbackId
              ? {
                  ...thread,
                  unreadMessageCount: Math.max(
                    thread.unreadMessageCount,
                    previousUnreadCount,
                  ),
                }
              : thread
          ),
          version: current.version + 1,
        }));
        await handleAuthorizedError(error);
      }
    },
    async resolveQr(input) {
      const token = requireToken();
      try {
        const result: QrResolution = await backendApi.resolveCabinetQr(
          token,
          typeof input === 'string' ? input : input.code,
        );
        updateState((current) => ({
          ...current,
          qrs: result.kind === 'initialize'
            ? uniqueById([result.qr, ...current.qrs])
            : current.qrs,
          skus: uniqueById([result.sku, ...current.skus]),
        }));
        return result;
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async initializeCabinet(input) {
      const token = requireToken();
      try {
        const result: CabinetAccessResult = await backendApi.initializeCabinet(token, {
          ...input,
          timeZone: input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC',
        });
        await refresh();
        return result;
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async createCabinetJoinInvitation({ cabinetId }) {
      const token = requireToken();
      try {
        const result = await backendApi.createCabinetJoinInvitation(token, cabinetId);
        return result.invitation;
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async revokeCabinetJoinInvitation({ cabinetId, invitationId }) {
      const token = requireToken();
      try {
        await backendApi.revokeCabinetJoinInvitation(token, cabinetId, invitationId);
      } catch (error) {
        await handleAuthorizedError(error);
      }
    },
    async joinCabinet(input) {
      const token = requireToken();
      try {
        const result: CabinetAccessResult = await backendApi.joinCabinet(token, input);
        await refresh();
        return result;
      } catch (error) {
        return handleAuthorizedError(error);
      }
    },
    async renameCabinet({ cabinetId, ...input }) {
      const current = stateRef.current;
      const userId = current.currentUserId;
      const cabinet = current.cabinets.find((candidate) => candidate.id === cabinetId);
      const offlineInput = {
        ...input,
        requestId: input.requestId ?? offlineOperationId('rename-cabinet'),
        expectedVersion: input.expectedVersion ?? cabinet?.version,
      };
      if (
        (offlineOverrideRef.current || offlineModeRef.current || !current.online || current.offlineRetryPending) &&
        userId &&
        cabinet &&
        isOfflineWriteAllowed(current, cabinetId, userId)
      ) {
        const applied = await enqueueOfflineOperation({
          id: offlineInput.requestId,
          actorUserId: userId,
          cabinetId,
          createdAt: new Date().toISOString(),
          baseCabinetVersion: cabinet.version,
          status: 'pending',
          type: 'rename_cabinet',
          baseFields: { name: cabinet.name },
          input: offlineInput,
        });
        return applied.cabinet!;
      }
      const token = requireToken();
      try {
        const cabinet = await backendApi.renameCabinet(token, cabinetId, offlineInput);
        await refresh();
        return cabinet;
      } catch (error) {
        if (
          isNetworkApiError(error) &&
          userId &&
          cabinet &&
          isOfflineWriteAllowed(stateRef.current, cabinetId, userId)
        ) {
          const applied = await enqueueOfflineOperation({
            id: offlineInput.requestId,
            actorUserId: userId,
            cabinetId,
            createdAt: new Date().toISOString(),
            baseCabinetVersion: cabinet.version,
            status: 'pending',
            type: 'rename_cabinet',
            baseFields: { name: cabinet.name },
            input: offlineInput,
          });
          return applied.cabinet!;
        }
        return handleAuthorizedError(error);
      }
    },
    async disconnectCabinet({ cabinetId, ...input }) {
      const token = requireToken();
      try {
        await backendApi.disconnectCabinet(token, cabinetId, input);
        await refresh();
      } catch (error) {
        await handleAuthorizedError(error);
      }
    },
    async deleteCabinet({ cabinetId, ...input }) {
      const current = stateRef.current;
      const userId = current.currentUserId;
      const cabinet = current.cabinets.find((candidate) => candidate.id === cabinetId);
      const offlineInput = {
        ...input,
        requestId: input.requestId ?? offlineOperationId('delete-cabinet'),
        ...(input.expectedVersion === undefined && cabinet ? { expectedVersion: cabinet.version } : {}),
      };
      if (
        (offlineOverrideRef.current || offlineModeRef.current || !current.online || current.offlineRetryPending) &&
        userId &&
        cabinet &&
        isOfflineWriteAllowed(current, cabinetId, userId)
      ) {
        await enqueueOfflineOperation({
          id: offlineInput.requestId!,
          actorUserId: userId,
          cabinetId,
          createdAt: new Date().toISOString(),
          baseCabinetVersion: cabinet.version,
          status: 'pending',
          type: 'delete_cabinet',
          input: offlineInput,
        });
        return;
      }
      const token = requireToken();
      try {
        await backendApi.deleteCabinet(token, cabinetId, offlineInput);
        await refresh();
      } catch (error) {
        if (isNetworkApiError(error) && userId && cabinet && isOfflineWriteAllowed(stateRef.current, cabinetId, userId)) {
          await enqueueOfflineOperation({
            id: offlineInput.requestId!,
            actorUserId: userId,
            cabinetId,
            createdAt: new Date().toISOString(),
            baseCabinetVersion: cabinet.version,
            status: 'pending',
            type: 'delete_cabinet',
            input: offlineInput,
          });
          return;
        }
        await handleAuthorizedError(error);
      }
    },
    async transferCabinetSuperAdmin({ cabinetId, membershipId, ...input }) {
      const token = requireToken();
      try {
        await backendApi.transferCabinetSuperAdmin(token, cabinetId, {
          membershipId,
          ...input,
        });
        await refresh();
      } catch (error) {
        await handleAuthorizedError(error);
      }
    },
    async removeMember({ cabinetId, membershipId, ...input }) {
      const token = requireToken();
      try {
        await backendApi.removeMember(token, cabinetId, membershipId, input);
        await refresh();
      } catch (error) {
        await handleAuthorizedError(error);
      }
    },
    async addKey({ cabinetId, ...input }) {
      const current = stateRef.current;
      const startedInOnlineMode = !offlineModeRef.current;
      const userId = current.currentUserId;
      const cabinet = current.cabinets.find((candidate) => candidate.id === cabinetId);
      const offlineInput: AddKeyRequest = {
        ...input,
        note: input.note ?? '',
        requestId: input.requestId ?? offlineOperationId('add-key'),
        ...(input.expectedVersion === undefined && cabinet ? { expectedVersion: cabinet.version } : {}),
      };
      const canQueue = Boolean(
        userId &&
        cabinet &&
        isOfflineWriteAllowed(current, cabinetId, userId, startedInOnlineMode),
      );
      if (canQueue && userId && cabinet) {
        const applied = await saveKeyWork({
          id: offlineInput.requestId!,
          actorUserId: userId,
          cabinetId,
          createdAt: new Date().toISOString(),
          baseCabinetVersion: cabinet.version,
          status: 'pending',
          type: 'add_key',
          input: offlineInput,
        }, startedInOnlineMode);
        return applied.key!;
      }
      const token = requireToken();
      let confirmed: Awaited<ReturnType<typeof backendApi.addKey>>;
      try {
        confirmed = await backendApi.addKey(token, cabinetId, offlineInput);
      } catch (error) {
        return handleAuthorizedError(error);
      }
      await refreshAfterConfirmedWrite(token, userId, { type: 'add', result: confirmed });
      return confirmed.key;
    },
    async updateKey({ keyId: requestedKeyId, ...input }) {
      const current = stateRef.current;
      const keyId = current.syncedIds?.get(requestedKeyId) ?? requestedKeyId;
      const userId = current.currentUserId;
      const key = current.keys.find((candidate) => candidate.id === keyId);
      const cabinet = key ? current.cabinets.find((candidate) => candidate.id === key.cabinetId) : undefined;
      const offlineInput: UpdateKeyRequest = {
        ...input,
        requestId: input.requestId ?? offlineOperationId('update-key'),
        ...(input.expectedVersion === undefined && cabinet ? { expectedVersion: cabinet.version } : {}),
      };
      const localTarget = keyId.startsWith(LOCAL_KEY_PREFIX);
      const canQueue = Boolean(
        (localTarget || offlineOverrideRef.current || offlineModeRef.current || !current.online || current.offlineRetryPending) &&
        userId &&
        key &&
        cabinet &&
        isOfflineWriteAllowed(current, cabinet.id, userId),
      );
      if (canQueue && userId && key && cabinet) {
        const applied = await enqueueOfflineOperation({
          id: offlineInput.requestId!,
          actorUserId: userId,
          cabinetId: cabinet.id,
          createdAt: new Date().toISOString(),
          baseCabinetVersion: cabinet.version,
          status: 'pending',
          type: 'update_key',
          baseFields: { name: key.name, note: key.note },
          keyId,
          input: offlineInput,
        });
        return applied.key!;
      }
      const token = requireToken();
      if (localTarget) throw new ApiError(409, 'REQUEST_IN_PROGRESS', '正在同步钥匙');
      try {
        const result = await backendApi.updateKey(token, keyId, offlineInput);
        await refresh();
        return result.key;
      } catch (error) {
        if (isNetworkApiError(error) && userId && key && cabinet && isOfflineWriteAllowed(stateRef.current, cabinet.id, userId)) {
          const applied = await enqueueOfflineOperation({
            id: offlineInput.requestId!,
            actorUserId: userId,
            cabinetId: cabinet.id,
            createdAt: new Date().toISOString(),
            baseCabinetVersion: cabinet.version,
            status: 'pending',
            type: 'update_key',
            baseFields: { name: key.name, note: key.note },
            keyId,
            input: offlineInput,
          });
          return applied.key!;
        }
        return handleAuthorizedError(error);
      }
    },
    async deleteKey({ keyId: requestedKeyId, ...input }) {
      const current = stateRef.current;
      const keyId = current.syncedIds?.get(requestedKeyId) ?? requestedKeyId;
      const userId = current.currentUserId;
      const key = current.keys.find((candidate) => candidate.id === keyId);
      const cabinet = key ? current.cabinets.find((candidate) => candidate.id === key.cabinetId) : undefined;
      const offlineInput: WriteOptions = {
        ...input,
        requestId: input.requestId ?? offlineOperationId('delete-key'),
        ...(input.expectedVersion === undefined && cabinet ? { expectedVersion: cabinet.version } : {}),
      };
      const localTarget = keyId.startsWith(LOCAL_KEY_PREFIX);
      const canQueue = Boolean(
        (localTarget || offlineOverrideRef.current || offlineModeRef.current || !current.online || current.offlineRetryPending) &&
        userId &&
        key &&
        cabinet &&
        isOfflineWriteAllowed(current, cabinet.id, userId),
      );
      if (canQueue && userId && key && cabinet) {
        await enqueueOfflineOperation({
          id: offlineInput.requestId!,
          actorUserId: userId,
          cabinetId: cabinet.id,
          createdAt: new Date().toISOString(),
          baseCabinetVersion: cabinet.version,
          status: 'pending',
          type: 'delete_key',
          baseFields: { name: key.name, note: key.note },
          keyId,
          input: offlineInput,
        });
        return;
      }
      const token = requireToken();
      if (localTarget) throw new ApiError(409, 'REQUEST_IN_PROGRESS', '正在同步钥匙');
      try {
        await backendApi.deleteKey(token, keyId, offlineInput);
        await refresh();
      } catch (error) {
        if (isNetworkApiError(error) && userId && key && cabinet && isOfflineWriteAllowed(stateRef.current, cabinet.id, userId)) {
          await enqueueOfflineOperation({
            id: offlineInput.requestId!,
            actorUserId: userId,
            cabinetId: cabinet.id,
            createdAt: new Date().toISOString(),
            baseCabinetVersion: cabinet.version,
            status: 'pending',
            type: 'delete_key',
            baseFields: { name: key.name, note: key.note },
            keyId,
            input: offlineInput,
          });
          return;
        }
        await handleAuthorizedError(error);
      }
    },
    async checkOutKey({ keyId: requestedKeyId, ...input }) {
      const current = stateRef.current;
      const keyId = current.syncedIds?.get(requestedKeyId) ?? requestedKeyId;
      const createdAt = new Date().toISOString();
      const startedInOnlineMode = !offlineModeRef.current;
      const userId = current.currentUserId;
      const key = current.keys.find((candidate) => candidate.id === keyId);
      const cabinet = key ? current.cabinets.find((candidate) => candidate.id === key.cabinetId) : undefined;
      const offlineInput: CheckoutKeyRequest = {
        ...input,
        requestId: input.requestId ?? offlineOperationId('checkout'),
        ...(input.expectedVersion === undefined && cabinet ? { expectedVersion: cabinet.version } : {}),
      };
      const canQueue = Boolean(
        userId &&
        key &&
        cabinet &&
        isOfflineWriteAllowed(current, cabinet.id, userId, startedInOnlineMode),
      );
      if (canQueue && userId && key && cabinet) {
        const applied = await saveKeyWork({
          id: offlineInput.requestId,
          actorUserId: userId,
          cabinetId: cabinet.id,
          createdAt,
          baseCabinetVersion: cabinet.version,
          status: 'pending',
          type: 'checkout',
          keyId,
          input: offlineInput,
        }, startedInOnlineMode);
        return { key: applied.key!, event: applied.event! };
      }
      const token = requireToken();
      if (keyId.startsWith(LOCAL_KEY_PREFIX)) throw new ApiError(404, 'KEY_NOT_FOUND', '钥匙不存在');
      let confirmed: Awaited<ReturnType<typeof backendApi.checkoutKey>>;
      try {
        confirmed = await backendApi.checkoutKey(token, keyId, offlineInput);
      } catch (error) {
        return handleAuthorizedError(error);
      }
      await refreshAfterConfirmedWrite(token, userId, { type: 'checkout', result: confirmed, input: offlineInput });
      return { key: confirmed.key, event: confirmed.event };
    },
    async returnKey({ keyId: requestedKeyId, ...input }) {
      const current = stateRef.current;
      const keyId = current.syncedIds?.get(requestedKeyId) ?? requestedKeyId;
      const startedInOnlineMode = !offlineModeRef.current;
      const userId = current.currentUserId;
      const key = current.keys.find((candidate) => candidate.id === keyId);
      const cabinet = key ? current.cabinets.find((candidate) => candidate.id === key.cabinetId) : undefined;
      const loanId = input.loanId
        ? current.syncedIds?.get(input.loanId) ?? input.loanId
        : current.loans.find((loan) => loan.keyId === keyId && loan.status === 'active')?.id;
      if (!loanId) throw new ApiError(409, 'NO_ACTIVE_LOAN', '该钥匙没有正在进行的借用');
      const offlineInput: ReturnKeyRequest = {
        ...input,
        loanId,
        requestId: input.requestId ?? offlineOperationId('return'),
        ...(input.expectedVersion === undefined && cabinet ? { expectedVersion: cabinet.version } : {}),
      };
      const localTarget = keyId.startsWith(LOCAL_KEY_PREFIX) || loanId.startsWith(LOCAL_LOAN_PREFIX);
      const canQueue = Boolean(
        (localTarget || offlineOverrideRef.current || offlineModeRef.current || !current.online || current.offlineRetryPending) &&
        userId &&
        key &&
        cabinet &&
        isOfflineWriteAllowed(current, cabinet.id, userId, startedInOnlineMode),
      );
      if (canQueue && userId && key && cabinet) {
        const applied = await saveKeyWork({
          id: offlineInput.requestId,
          actorUserId: userId,
          cabinetId: cabinet.id,
          createdAt: new Date().toISOString(),
          baseCabinetVersion: cabinet.version,
          status: 'pending',
          type: 'return',
          keyId,
          input: offlineInput,
        }, startedInOnlineMode);
        return { key: applied.key!, event: applied.event! };
      }
      const token = requireToken();
      if (localTarget) throw new ApiError(409, 'REQUEST_IN_PROGRESS', '正在同步钥匙');
      let confirmed: Awaited<ReturnType<typeof backendApi.returnKey>>;
      try {
        confirmed = await backendApi.returnKey(token, keyId, offlineInput);
      } catch (error) {
        if (isNetworkApiError(error) && userId && key && cabinet && isOfflineWriteAllowed(stateRef.current, cabinet.id, userId, startedInOnlineMode)) {
          const applied = await enqueueOfflineOperation({
            id: offlineInput.requestId,
            actorUserId: userId,
            cabinetId: cabinet.id,
            createdAt: new Date().toISOString(),
            baseCabinetVersion: cabinet.version,
            status: 'pending',
            type: 'return',
            keyId,
            input: offlineInput,
          }, { startedInOnlineMode, connectionFailed: true, token });
          return { key: applied.key!, event: applied.event! };
        }
        return handleAuthorizedError(error);
      }
      await refreshAfterConfirmedWrite(token, userId, { type: 'return', result: confirmed });
      return { key: confirmed.key, event: confirmed.event };
    },
    async deleteCabinetKeys({ cabinetId, ...input }) {
      const current = stateRef.current;
      const userId = current.currentUserId;
      const cabinet = current.cabinets.find((candidate) => candidate.id === cabinetId);
      const offlineInput = {
        ...input,
        requestId: input.requestId ?? offlineOperationId('delete-cabinet-keys'),
        ...(input.expectedVersion === undefined && cabinet ? { expectedVersion: cabinet.version } : {}),
      };
      if (
        (offlineOverrideRef.current || offlineModeRef.current || !current.online || current.offlineRetryPending) &&
        userId &&
        cabinet &&
        isOfflineWriteAllowed(current, cabinetId, userId)
      ) {
        await enqueueOfflineOperation({
          id: offlineInput.requestId!,
          actorUserId: userId,
          cabinetId,
          createdAt: new Date().toISOString(),
          baseCabinetVersion: cabinet.version,
          status: 'pending',
          type: 'delete_cabinet_keys',
          input: offlineInput,
        });
        return { deletedCount: current.keys.filter((key) => key.cabinetId === cabinetId).length };
      }
      const token = requireToken();
      try {
        const result = await backendApi.deleteCabinetKeys(token, cabinetId, offlineInput);
        await refresh();
        return { deletedCount: result.deletedCount };
      } catch (error) {
        if (isNetworkApiError(error) && userId && cabinet && isOfflineWriteAllowed(stateRef.current, cabinetId, userId)) {
          const deletedCount = current.keys.filter((key) => key.cabinetId === cabinetId).length;
          await enqueueOfflineOperation({
            id: offlineInput.requestId!,
            actorUserId: userId,
            cabinetId,
            createdAt: new Date().toISOString(),
            baseCabinetVersion: cabinet.version,
            status: 'pending',
            type: 'delete_cabinet_keys',
            input: offlineInput,
          });
          return { deletedCount };
        }
        return handleAuthorizedError(error);
      }
    },
    async setOnline({ online }) {
      if (offlineModeRef.current) return;
      if (!online && !offlineOverrideRef.current) connectionLossRevisionRef.current += 1;
      offlineOverrideRef.current = !online;
      if (online && tokenRef.current) {
        await refresh();
        return;
      }
      updateState((current) => ({
        ...current,
        online,
        workspaceRefreshing: online && current.workspaceRefreshing,
        now: new Date().toISOString(),
      }));
    },
  }), [
    clearAuthentication,
    enqueueOfflineOperation,
    enqueueRefresh,
    flushOfflineQueue,
    handleAuthorizedError,
    hydrate,
    loadWorkspace,
    persistOfflineSnapshot,
    persistSignedInSession,
    refresh,
    refreshAfterConfirmedWrite,
    refreshIfStale,
    saveKeyWork,
    requireToken,
    restoreOfflineWorkspace,
    updateSessionUser,
    updateState,
    withOfflineStorage,
  ]);

  const selectors = useMemo(() => createAppSelectors(state), [state]);
  const value = useMemo<AppContextValue>(() => ({
    state,
    currentUser: state.currentUser,
    actions,
    selectors,
  }), [actions, selectors, state]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error('APP_PROVIDER_REQUIRED');
  return context;
}

import type { backendApi } from '@/api/backend';
import { ApiError, isApiError, isNetworkApiError } from '@/api/client';
import type { OfflineOperation } from '@/api/offline-storage';

type ReplayApi = Pick<typeof backendApi,
  'addKey' | 'updateKey' | 'deleteKey' | 'checkoutKey' | 'returnKey' | 'renameCabinet' |
  'deleteCabinetKeys' | 'deleteCabinet' | 'getKeyCreationResult' | 'getCheckoutResult' | 'listKeyReturnEvents'
>;

type ReplayOptions = {
  operations: OfflineOperation[];
  api: ReplayApi;
  token: string;
  persist: (operations: OfflineOperation[]) => Promise<void>;
  legacyReturnLoanIds?: ReadonlyMap<string, string>;
  retryConflicts?: boolean;
  shouldContinue?: () => boolean;
};

const LOCAL_KEY_PREFIX = 'local-key-';
const LOCAL_LOAN_PREFIX = 'local-loan-';

export function localKeyId(operationId: string): string {
  return `${LOCAL_KEY_PREFIX}${operationId}`;
}

export function localLoanId(operationId: string): string {
  return `${LOCAL_LOAN_PREFIX}${operationId}`;
}

function canRebase(operation: OfflineOperation): boolean {
  return operation.type !== 'delete_cabinet' && operation.type !== 'delete_cabinet_keys';
}

function isTransient(error: unknown): boolean {
  return isNetworkApiError(error) || (isApiError(error) && (
    error.status === 408 || error.status === 429 || error.status >= 500 || error.code === 'REQUEST_IN_PROGRESS'
  ));
}

function needsAutomaticRecovery(operation: OfflineOperation): boolean {
  if (operation.conflictCode === 'KEY_NOT_FOUND' && 'keyId' in operation) {
    return operation.keyId.startsWith(LOCAL_KEY_PREFIX) || operation.type === 'delete_key';
  }
  return operation.type === 'return' && operation.input.loanId !== undefined &&
    (operation.conflictCode === 'KEY_NOT_BORROWED' || operation.conflictCode === 'ACTIVE_LOAN_NOT_FOUND');
}

function recoverLegacyReturns(
  operations: OfflineOperation[],
  legacyReturnLoanIds: ReadonlyMap<string, string>,
): OfflineOperation[] {
  const unreturnedCheckouts = new Map<string, string>();
  return operations.map((operation) => {
    if (operation.type === 'checkout') {
      unreturnedCheckouts.set(operation.keyId, localLoanId(operation.id));
    } else if (operation.type === 'return') {
      const loanId = operation.input.loanId ?? legacyReturnLoanIds.get(operation.id) ??
        unreturnedCheckouts.get(operation.keyId);
      unreturnedCheckouts.delete(operation.keyId);
      if (loanId && !operation.input.loanId) {
        return { ...operation, input: { ...operation.input, loanId } };
      }
    }
    return operation;
  });
}

async function resolveTargets(
  operation: OfflineOperation,
  api: ReplayApi,
  token: string,
  shouldContinue: () => boolean,
): Promise<OfflineOperation> {
  let resolved = operation;
  if ('keyId' in resolved && resolved.keyId.startsWith(LOCAL_KEY_PREFIX)) {
    const result = await api.getKeyCreationResult(token, resolved.cabinetId, resolved.keyId.slice(LOCAL_KEY_PREFIX.length));
    resolved = { ...resolved, keyId: result.keyId };
  }
  if (resolved.type !== 'return' || !shouldContinue()) return resolved;

  const { loanId } = resolved.input;
  if (!loanId) throw new ApiError(409, 'RETURN_LOAN_ID_REQUIRED', '缺少原借用记录');
  if (!loanId.startsWith(LOCAL_LOAN_PREFIX)) return resolved;

  const result = await api.getCheckoutResult(token, resolved.cabinetId, loanId.slice(LOCAL_LOAN_PREFIX.length));
  if (result.keyId !== resolved.keyId) {
    throw new ApiError(409, 'RETURN_LOAN_KEY_MISMATCH', '原借用记录与钥匙不一致');
  }
  return { ...resolved, input: { ...resolved.input, loanId: result.loanId } };
}

type SyncedIdentity = { keyId?: string; loanId?: string };

async function submit(operation: OfflineOperation, api: ReplayApi, token: string): Promise<SyncedIdentity> {
  switch (operation.type) {
    case 'add_key': {
      const result = await api.addKey(token, operation.cabinetId, operation.input);
      return { keyId: result.key.id };
    }
    case 'checkout': {
      const result = await api.checkoutKey(token, operation.keyId, {
        ...operation.input,
        checkedOutAt: operation.input.checkedOutAt ?? operation.createdAt,
      });
      return { loanId: result.event.relatedLoanId ?? undefined };
    }
    case 'return':
      await api.returnKey(token, operation.keyId, {
        ...operation.input,
        returnedAt: operation.input.returnedAt ?? operation.createdAt,
      });
      break;
    case 'update_key':
      await api.updateKey(token, operation.keyId, operation.input);
      break;
    case 'delete_key':
      await api.deleteKey(token, operation.keyId, operation.input);
      break;
    case 'rename_cabinet':
      await api.renameCabinet(token, operation.cabinetId, operation.input);
      break;
    case 'delete_cabinet_keys':
      await api.deleteCabinetKeys(token, operation.cabinetId, operation.input);
      break;
    case 'delete_cabinet':
      await api.deleteCabinet(token, operation.cabinetId, operation.input);
      break;
  }
  return {};
}

export async function replayOfflineOperations({
  operations,
  api,
  token,
  persist,
  legacyReturnLoanIds = new Map(),
  retryConflicts = false,
  shouldContinue = () => true,
}: ReplayOptions) {
  const queue = new Map(recoverLegacyReturns(operations, legacyReturnLoanIds).map((operation) => [operation.id, operation]));
  const blockedCabinets = new Set<string>();
  const persistQueue = () => persist([...queue.values()]);
  if (operations.some((operation) => queue.get(operation.id) !== operation)) await persistQueue();
  let retryPending = false;
  let retryError: unknown;
  let hadProgress = false;

  for (const [id, queued] of queue) {
    if (!shouldContinue()) break;
    if (blockedCabinets.has(queued.cabinetId)) continue;
    if (queued.status === 'conflict' && !retryConflicts && !needsAutomaticRecovery(queued)) {
      blockedCabinets.add(queued.cabinetId);
      continue;
    }

    let operation = queued;
    let targetsResolved = false;
    let identity: SyncedIdentity = {};
    try {
      operation = await resolveTargets(operation, api, token, shouldContinue);
      if (!shouldContinue()) break;
      targetsResolved = true;
      try {
        identity = await submit(operation, api, token);
      } catch (error) {
        const version = isApiError(error) && error.code === 'VERSION_CONFLICT' ? error.details?.actualVersion : undefined;
        if (typeof version !== 'number' || !canRebase(operation)) throw error;
        if (!shouldContinue()) break;
        if (operation.type === 'checkout') {
          const { items: [latestReturn] } = await api.listKeyReturnEvents(token, operation.cabinetId, operation.keyId);
          if (!shouldContinue()) break;
          // The form rounds to minutes. A return earlier in that minute can precede the actual checkout.
          const checkoutTime = Math.max(
            Date.parse(operation.createdAt),
            Date.parse(operation.input.checkedOutAt ?? operation.createdAt),
          );
          if (latestReturn && Date.parse(latestReturn.occurredAt) > checkoutTime) {
            throw new ApiError(409, 'KEY_NOT_AVAILABLE', '钥匙在离线领取时间之后有归还记录');
          }
        }
        operation = { ...operation, baseCabinetVersion: version, input: { ...operation.input, expectedVersion: version } } as OfflineOperation;
        identity = await submit(operation, api, token);
      }
    } catch (error) {
      if (!shouldContinue()) break;
      const code = isApiError(error) ? error.code : 'SYNC_FAILED';
      if (isApiError(error) && error.status === 401) throw error;
      // Only a DELETE against a verified ID may treat absence as the desired result.
      if (!(targetsResolved && operation.type === 'delete_key' && code === 'KEY_NOT_FOUND')) {
        retryPending = isTransient(error) || (code === 'VERSION_CONFLICT' && canRebase(operation));
        const nextStatus = retryPending ? 'pending' : 'conflict';
        const conflictCode = retryPending ? undefined : code;
        if (operation !== queued || queued.status !== nextStatus || queued.conflictCode !== conflictCode) {
          queue.set(id, { ...operation, status: nextStatus, conflictCode });
          await persistQueue();
        }
        if (retryPending) {
          retryError = error;
          break;
        }
        blockedCabinets.add(operation.cabinetId);
        continue;
      }
    }

    queue.delete(id);
    // Store the dependent IDs in the same write that removes their completed operation.
    for (const [dependentId, dependent] of queue) {
      if (dependent.cabinetId !== operation.cabinetId) continue;
      if (identity.keyId && 'keyId' in dependent && dependent.keyId === localKeyId(id)) {
        queue.set(dependentId, { ...dependent, keyId: identity.keyId });
      }
      if (identity.loanId && dependent.type === 'return' && dependent.input.loanId === localLoanId(id)) {
        queue.set(dependentId, { ...dependent, input: { ...dependent.input, loanId: identity.loanId } });
      }
    }
    await persistQueue();
    hadProgress = true;
  }

  return { operations: [...queue.values()], retryPending, retryError, hadProgress };
}

import { loanTimeOverlapSchema } from '@uniclife/shared';

import type { backendApi } from '@/api/backend';
import { ApiError, isApiError, isNetworkApiError } from '@/api/client';
import type { OfflineOperation } from '@/api/offline-storage';

import {
  blocksOperation, LOCAL_KEY_PREFIX, LOCAL_LOAN_PREFIX, localLoanId, pairedReturn,
} from './offline-conflicts';
import { receiptIds, resolveOperationIds, type OfflineReceipt } from './offline-receipt';

type ReplayApi = Pick<typeof backendApi,
  'addKey' | 'updateKey' | 'deleteKey' | 'syncLoan' | 'returnKey' | 'renameCabinet' |
  'deleteCabinetKeys' | 'deleteCabinet' | 'getKeyCreationResult' | 'getCheckoutResult' | 'getCabinet'
>;

type ReplayOptions = {
  operations: OfflineOperation[];
  api: ReplayApi;
  token: string;
  persist: (operations: OfflineOperation[], receipt?: OfflineReceipt) => Promise<void>;
  legacyReturnLoanIds?: ReadonlyMap<string, string>;
  onlyId?: string;
  shouldContinue?: () => boolean;
};

function canRebase(operation: OfflineOperation): boolean {
  return operation.type !== 'delete_cabinet' && operation.type !== 'delete_cabinet_keys';
}

function isTransient(error: unknown): boolean {
  return isNetworkApiError(error) || (isApiError(error) && (
    error.status === 408 || error.status === 429 || error.status >= 500 || error.code === 'REQUEST_IN_PROGRESS'
  ));
}

export function shouldReplay(operation: OfflineOperation): boolean {
  if (operation.status === 'pending') return true;
  // Revisit the old client-side false positive once with the full loan interval.
  if (operation.type === 'checkout' && operation.conflictCode === 'KEY_NOT_AVAILABLE') return true;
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
    if (operation.type !== 'checkout' && operation.type !== 'return') return operation;
    const key = JSON.stringify([operation.actorUserId, operation.cabinetId, operation.keyId]);
    if (operation.type === 'checkout') {
      unreturnedCheckouts.set(key, localLoanId(operation.id));
    } else if (operation.type === 'return') {
      const loanId = operation.input.loanId ?? legacyReturnLoanIds.get(operation.id) ??
        unreturnedCheckouts.get(key);
      unreturnedCheckouts.delete(key);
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

// Reapply only fields that this device changed, and only against their original
// values. A version increase alone says nothing about which field changed.
async function rebase(operation: OfflineOperation, api: ReplayApi, token: string, version: number): Promise<OfflineOperation | OfflineReceipt> {
  const editConflict = () => new ApiError(409, 'EDIT_CONFLICT', 'Record changed');
  if (operation.type === 'update_key' || operation.type === 'rename_cabinet' || operation.type === 'delete_key') {
    const detail = await api.getCabinet(token, operation.cabinetId);
    const currentVersion = detail.cabinet.version;
    if (detail.cabinet.id !== operation.cabinetId || typeof currentVersion !== 'number') throw editConflict();
    const base = operation.baseFields;
    if (operation.type === 'rename_cabinet') {
      if (detail.cabinet.name === operation.input.name) return { operation, project: true, cabinetVersion: currentVersion };
      if (detail.cabinet.name !== base?.name) throw editConflict();
    } else {
      const key = detail.keys.find(candidate => candidate.id === operation.keyId);
      if (!key) throw new ApiError(404, 'KEY_NOT_FOUND', 'Key not found');
      if (operation.type === 'delete_key') {
        if (!base || key.name !== base.name || key.note !== base.note) throw editConflict();
        if (key.status === 'borrowed') throw new ApiError(409, 'KEY_BORROWED', 'Key on loan');
        if (key.status !== 'available') throw editConflict();
      } else {
        const input = { ...operation.input, expectedVersion: currentVersion };
        for (const field of ['name', 'note'] as const) {
          if (input[field] === undefined || input[field] === base?.[field] || input[field] === key[field]) {
            delete input[field];
          } else if (key[field] !== base?.[field]) {
            throw editConflict();
          }
        }
        if (input.name === undefined && input.note === undefined) {
          return { operation, write: { type: 'update', result: { key, cabinetVersion: currentVersion } } };
        }
        return { ...operation, input };
      }
    }
    version = currentVersion;
  }
  return { ...operation, input: { ...operation.input, expectedVersion: version } } as OfflineOperation;
}

async function submit(
  operation: OfflineOperation,
  api: ReplayApi,
  token: string,
  returned?: Extract<OfflineOperation, { type: 'return' }>,
): Promise<OfflineReceipt> {
  switch (operation.type) {
    case 'add_key': {
      const result = await api.addKey(token, operation.cabinetId, operation.input);
      return { operation, key: result.key, cabinetVersion: result.cabinetVersion };
    }
    case 'checkout': {
      const result = await api.syncLoan(token, operation.keyId, {
        checkout: { ...operation.input, checkedOutAt: operation.input.checkedOutAt ?? operation.createdAt },
        returned: returned && {
          requestId: returned.input.requestId,
          returnedAt: returned.input.returnedAt ?? returned.createdAt,
        },
        correction: operation.correction,
      });
      return { operation, loanId: result.loanId, returned };
    }
    case 'return': {
      const result = await api.returnKey(token, operation.keyId, {
        ...operation.input,
        returnedAt: operation.input.returnedAt ?? operation.createdAt,
      });
      return { operation, write: { type: 'return', result } };
    }
    case 'update_key': {
      const result = await api.updateKey(token, operation.keyId, operation.input);
      return { operation, write: { type: 'update', result } };
    }
    case 'delete_key': {
      const result = await api.deleteKey(token, operation.keyId, operation.input);
      return { operation, project: true, cabinetVersion: result.cabinetVersion };
    }
    case 'rename_cabinet': {
      const cabinet = await api.renameCabinet(token, operation.cabinetId, operation.input);
      return { operation, project: true, cabinetVersion: cabinet?.version };
    }
    case 'delete_cabinet_keys':
      await api.deleteCabinetKeys(token, operation.cabinetId, operation.input);
      return { operation, project: true };
    case 'delete_cabinet':
      await api.deleteCabinet(token, operation.cabinetId, operation.input);
      return { operation, project: true };
  }
}

export async function replayOfflineOperations({
  operations,
  api,
  token,
  persist,
  legacyReturnLoanIds = new Map(),
  onlyId,
  shouldContinue = () => true,
}: ReplayOptions) {
  const queue = new Map(recoverLegacyReturns(operations, legacyReturnLoanIds).map((operation) => [operation.id, operation]));
  const blocked: OfflineOperation[] = [];
  const persistQueue = () => persist([...queue.values()]);
  if (operations.some((operation) => queue.get(operation.id) !== operation)) await persistQueue();
  let retryPending = false;
  let retryError: unknown;
  let hadProgress = false;

  for (const [id, queued] of queue) {
    if (!shouldContinue()) break;
    if (blocked.some(item => blocksOperation(item, queued))) continue;
    if ((onlyId && onlyId !== id) || !shouldReplay(queued)) {
      blocked.push(queued);
      continue;
    }

    const returned = pairedReturn(queued, queue.values());
    let operation = queued;
    let targetsResolved = false;
    let receipt: OfflineReceipt;
    try {
      operation = await resolveTargets(operation, api, token, shouldContinue);
      if (!shouldContinue()) break;
      targetsResolved = true;
      try {
        // Local projections also increment the version. Two matching numbers
        // need not represent the same edit if an earlier write was skipped.
        const checked = operation.baseFields && (operation.type === 'rename_cabinet' ||
          operation.type === 'update_key' || operation.type === 'delete_key')
          ? await rebase(operation, api, token, operation.baseCabinetVersion)
          : operation;
        if (!shouldContinue()) break;
        receipt = 'operation' in checked ? checked : await submit(checked, api, token, returned);
      } catch (error) {
        const version = isApiError(error) && error.code === 'VERSION_CONFLICT' ? error.details?.actualVersion : undefined;
        if (typeof version !== 'number' || !canRebase(operation) || operation.type === 'checkout') throw error;
        if (!shouldContinue()) break;
        const adjusted = await rebase(operation, api, token, version);
        if (!shouldContinue()) break;
        receipt = 'operation' in adjusted ? adjusted : await submit(adjusted, api, token);
      }
    } catch (error) {
      if (!shouldContinue()) break;
      const code = isApiError(error) ? error.code : 'SYNC_FAILED';
      if (isApiError(error) && error.status === 401) throw error;
      // Only a DELETE against a verified ID may treat absence as the desired result.
      if (targetsResolved && operation.type === 'delete_key' && code === 'KEY_NOT_FOUND') {
        receipt = { operation, project: true };
      } else {
        // Keep a loan queued during a staggered backend rollout. Never fall back
        // to two current-state writes against a server missing the new route.
        const missingRoute = operation.type === 'checkout' && isApiError(error) &&
          error.status === 404 && ['REQUEST_FAILED', 'NOT_FOUND', 'INVALID_RESPONSE'].includes(code);
        retryPending = missingRoute || isTransient(error) || (code === 'VERSION_CONFLICT' && canRebase(operation));
        const nextStatus = retryPending ? 'pending' : 'conflict';
        const conflictCode = retryPending ? undefined : code;
        const overlap = code === 'LOAN_TIME_OVERLAP' && isApiError(error)
          ? loanTimeOverlapSchema.safeParse(error.details).data : undefined;
        if (queued.status !== nextStatus || queued.conflictCode !== conflictCode || overlap) {
          // Preserve local IDs on failure so the checkout and return stay linked.
          queue.set(id, { ...queued, status: nextStatus, conflictCode, ...(overlap && { overlap }) });
          await persistQueue();
        }
        if (retryPending) {
          retryError = error;
          break;
        }
        blocked.push(queue.get(id)!);
        continue;
      }
    }

    queue.delete(id);
    if (returned) queue.delete(returned.id);
    const ids = receiptIds(receipt);
    if (ids) {
      for (const [dependentId, dependent] of queue) {
        if (dependent.cabinetId !== operation.cabinetId || dependent.actorUserId !== operation.actorUserId) continue;
        queue.set(dependentId, resolveOperationIds(dependent, ids));
      }
    }
    await persist([...queue.values()], receipt);
    hadProgress = true;
  }

  return { operations: [...queue.values()], retryPending, retryError, hadProgress };
}

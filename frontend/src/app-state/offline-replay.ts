import { loanTimeOverlapSchema } from '@uniclife/shared';

import type { backendApi } from '@/api/backend';
import { ApiError, isApiError, isNetworkApiError } from '@/api/client';
import type { OfflineOperation } from '@/api/offline-storage';

import {
  blocksOperation, LOCAL_KEY_PREFIX, LOCAL_LOAN_PREFIX, localKeyId, localLoanId, pairedReturn,
} from './offline-conflicts';

type ReplayApi = Pick<typeof backendApi,
  'addKey' | 'updateKey' | 'deleteKey' | 'syncLoan' | 'returnKey' | 'renameCabinet' |
  'deleteCabinetKeys' | 'deleteCabinet' | 'getKeyCreationResult' | 'getCheckoutResult' | 'getCabinet'
>;

type ReplayOptions = {
  operations: OfflineOperation[];
  api: ReplayApi;
  token: string;
  persist: (operations: OfflineOperation[]) => Promise<void>;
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

type SyncedIdentity = { keyId?: string; loanId?: string };

// Reapply only fields that this device changed, and only against their original
// values. A version increase alone says nothing about which field changed.
async function rebase(operation: OfflineOperation, api: ReplayApi, token: string, version: number) {
  const editConflict = () => new ApiError(409, 'EDIT_CONFLICT', 'Record changed');
  if (operation.type === 'update_key' || operation.type === 'rename_cabinet' || operation.type === 'delete_key') {
    const detail = await api.getCabinet(token, operation.cabinetId);
    const currentVersion = detail.cabinet.version;
    if (detail.cabinet.id !== operation.cabinetId || typeof currentVersion !== 'number') throw editConflict();
    const base = operation.baseFields;
    if (operation.type === 'rename_cabinet') {
      if (detail.cabinet.name === operation.input.name) return null;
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
        if (input.name === undefined && input.note === undefined) return null;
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
): Promise<SyncedIdentity> {
  switch (operation.type) {
    case 'add_key': {
      const result = await api.addKey(token, operation.cabinetId, operation.input);
      return { keyId: result.key.id };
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
      return { loanId: result.loanId };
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
    let identity: SyncedIdentity = {};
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
        if (checked) identity = await submit(checked, api, token, returned);
      } catch (error) {
        const version = isApiError(error) && error.code === 'VERSION_CONFLICT' ? error.details?.actualVersion : undefined;
        if (typeof version !== 'number' || !canRebase(operation) || operation.type === 'checkout') throw error;
        if (!shouldContinue()) break;
        const adjusted = await rebase(operation, api, token, version);
        if (!shouldContinue()) break;
        if (adjusted) identity = await submit(adjusted, api, token);
      }
    } catch (error) {
      if (!shouldContinue()) break;
      const code = isApiError(error) ? error.code : 'SYNC_FAILED';
      if (isApiError(error) && error.status === 401) throw error;
      // Only a DELETE against a verified ID may treat absence as the desired result.
      if (!(targetsResolved && operation.type === 'delete_key' && code === 'KEY_NOT_FOUND')) {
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
    // Store the dependent IDs in the same write that removes their completed operation.
    for (const [dependentId, dependent] of queue) {
      if (dependent.cabinetId !== operation.cabinetId || dependent.actorUserId !== operation.actorUserId) continue;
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

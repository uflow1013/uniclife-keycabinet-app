import type { Key } from '@uniclife/shared';

import type { OfflineOperation } from '@/api/offline-storage';

import { uniqueById } from './collections';
import { applyConfirmedKeyWrite, type ConfirmedKeyWrite } from './confirmed-key-write';
import { localKeyId, localLoanId, pairedReturn } from './offline-conflicts';
import type { AppState } from './types';

type Operation<T extends OfflineOperation['type']> = Extract<OfflineOperation, { type: T }>;

export type OfflineReceipt =
  | { operation: Operation<'add_key'>; key: Key; cabinetVersion: number }
  | { operation: Operation<'update_key'>; write: Extract<ConfirmedKeyWrite, { type: 'update' }> }
  | { operation: Operation<'return'>; write: Extract<ConfirmedKeyWrite, { type: 'return' }> }
  | { operation: Operation<'checkout'>; loanId: string; returned?: Operation<'return'> }
  | {
      operation: Operation<'delete_key' | 'rename_cabinet' | 'delete_cabinet_keys' | 'delete_cabinet'>;
      project: true;
      cabinetVersion?: number;
    };

export function resolveOperationIds(operation: OfflineOperation, ids?: ReadonlyMap<string, string>): OfflineOperation {
  if (!ids || !('keyId' in operation)) return operation;
  const keyId = ids.get(operation.keyId) ?? operation.keyId;
  if (operation.type === 'return' && operation.input.loanId) {
    const loanId = ids.get(operation.input.loanId);
    if (loanId) return { ...operation, keyId, input: { ...operation.input, loanId } };
  }
  return keyId === operation.keyId ? operation : { ...operation, keyId };
}

export function receiptIds(receipt: OfflineReceipt) {
  if ('write' in receipt || 'project' in receipt) return undefined;
  return 'key' in receipt
    ? new Map([[localKeyId(receipt.operation.id), receipt.key.id]])
    : new Map([[localLoanId(receipt.operation.id), receipt.loanId]]);
}

// Merge only changes made by this replay. Local resolutions and new writes
// may have been saved while the server was handling the request.
export function mergeReplayQueue(
  latest: OfflineOperation[],
  previous: ReadonlyMap<string, OfflineOperation>,
  running: ReadonlyMap<string, OfflineOperation>,
  receipt?: OfflineReceipt,
) {
  const ids = receipt && receiptIds(receipt);
  return latest.flatMap((pending): OfflineOperation[] => {
    const replacement = running.get(pending.id);
    if (!previous.has(pending.id) || previous.get(pending.id) === replacement) {
      return [receipt && pending.actorUserId === receipt.operation.actorUserId &&
        pending.cabinetId === receipt.operation.cabinetId ? resolveOperationIds(pending, ids) : pending];
    }
    // An open loan can overlap the next loan even when its completed
    // interval doesn't. Retry once only if the return arrived in flight.
    if (replacement?.type === 'checkout' && replacement.conflictCode === 'LOAN_TIME_OVERLAP' &&
      !pairedReturn(replacement, previous.values()) && pairedReturn(replacement, latest)?.status === 'pending') {
      return [{ ...replacement, status: 'pending', conflictCode: undefined, overlap: undefined }];
    }
    return replacement ? [replacement] : [];
  });
}

// A form can be open, or a later edit/return already saved, when the server
// assigns its ID. Rename references without undoing those newer local changes.
export function applyReceipt(
  state: AppState,
  receipt: OfflineReceipt,
  pending: readonly OfflineOperation[] = [],
): AppState {
  if ('project' in receipt) return state;
  if ('write' in receipt) {
    if (receipt.write.type === 'update') return state;
    const { key, event } = receipt.write.result;
    const id = `local-event-${receipt.operation.id}`;
    // The server may acknowledge an earlier return by a different member.
    // Replace the provisional event and close only the loan on that receipt.
    const confirmed = applyConfirmedKeyWrite({
      ...state,
      events: state.events.filter(item => item.id !== id),
    }, receipt.write);
    // A newer local checkout, edit or deletion wins even if another member
    // raised the server's cabinet version while this return was in flight.
    const preserveKey = pending.some(op => op.cabinetId === key.cabinetId &&
      (op.type === 'delete_cabinet_keys' || op.type === 'delete_cabinet' || ('keyId' in op && op.keyId === key.id))) ||
      state.loans.some(loan => loan.keyId === key.id && loan.status === 'active' && loan.id !== event.relatedLoanId);
    return preserveKey ? { ...confirmed, keys: state.keys, slots: state.slots } : confirmed;
  }
  const syncedIds = new Map(state.syncedIds);
  for (const [local, actual] of receiptIds(receipt) ?? []) syncedIds.set(local, actual);
  if ('key' in receipt) {
    const id = localKeyId(receipt.operation.id);
    const keyId = receipt.key.id;
    return {
      ...state,
      syncedIds,
      cabinets: state.cabinets.map(cabinet => cabinet.id === receipt.operation.cabinetId &&
        cabinet.version < receipt.cabinetVersion ? { ...cabinet, version: receipt.cabinetVersion } : cabinet),
      keys: uniqueById(state.keys.map(key => key.id !== id ? key : {
        ...key, id: keyId, createdAt: receipt.key.createdAt,
        name: key.name === receipt.operation.input.name ? receipt.key.name : key.name,
        note: key.note === (receipt.operation.input.note ?? '') ? receipt.key.note : key.note,
        updatedAt: key.updatedAt === key.createdAt ? receipt.key.updatedAt : key.updatedAt,
      })),
      slots: state.slots.map(slot => slot.keyId === id ? { ...slot, keyId } : slot),
      loans: state.loans.map(loan => loan.keyId === id ? { ...loan, keyId } : loan),
      events: state.events.map(event => event.keyId === id ? { ...event, keyId } : event),
    };
  }
  const id = localLoanId(receipt.operation.id);
  return {
    ...state,
    syncedIds,
    loans: uniqueById(state.loans.map(loan => loan.id === id ? { ...loan, id: receipt.loanId } : loan)),
    events: state.events.map(event => event.relatedLoanId === id ? { ...event, relatedLoanId: receipt.loanId } : event),
  };
}

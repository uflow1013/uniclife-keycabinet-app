import type { LoanTimeOverlap } from '@uniclife/shared';

import type { OfflineOperation } from '@/api/offline-storage';

import type { AppState } from './types';

export type OfflineConflict = {
  operation: OfflineOperation;
  dependentCount: number;
  returnedAt?: string;
  cabinetName?: string;
  keyName?: string;
  server?: LoanTimeOverlap;
};

export type ConflictResolution =
  | { type: 'discard'; expectedDependentCount: number }
  | { type: 'retry' }
  | { type: 'move'; slotId: string }
  | { type: 'keep'; expectedVersion: number }
  | { type: 'correct'; checkedOutAt: string; returnedAt?: string; reason: string };

export const LOCAL_KEY_PREFIX = 'local-key-';
export const LOCAL_LOAN_PREFIX = 'local-loan-';

export function localKeyId(operationId: string): string {
  return LOCAL_KEY_PREFIX + operationId;
}

export function localLoanId(operationId: string): string {
  return LOCAL_LOAN_PREFIX + operationId;
}

export function pairedReturn(operation: OfflineOperation, queue: Iterable<OfflineOperation>) {
  if (operation.type !== 'checkout') return undefined;
  for (const other of queue) {
    if (other.type === 'return' && dependsOn(operation, other)) return other;
  }
  return undefined;
}

// A later operation on the same physical key need not depend on this particular loan.
function dependsOn(parent: OfflineOperation, other: OfflineOperation) {
  if (parent.cabinetId !== other.cabinetId || parent.actorUserId !== other.actorUserId) return false;
  if (parent.type === 'add_key') return 'keyId' in other && other.keyId === localKeyId(parent.id);
  return parent.type === 'checkout' && other.type === 'return' && other.keyId === parent.keyId &&
    other.input.loanId === localLoanId(parent.id);
}

export function conflictRoots(queue: OfflineOperation[]) {
  const conflicts = queue.filter(op => op.status === 'conflict');
  return conflicts.filter(op => !conflicts.some(parent => dependsOn(parent, op)));
}

export function describeConflicts(queue: OfflineOperation[], state: AppState): OfflineConflict[] {
  return conflictRoots(queue).map(operation => {
    const returned = pairedReturn(operation, queue);
    const keyName = operation.type === 'add_key' ? operation.input.name : 'keyId' in operation
      ? state.keys.find(key => key.id === operation.keyId && key.cabinetId === operation.cabinetId)?.name
      : undefined;
    return {
      operation,
      dependentCount: queue.filter(other => dependsOn(operation, other)).length,
      returnedAt: returned && (returned.input.returnedAt ?? returned.createdAt),
      cabinetName: state.cabinets.find(cabinet => cabinet.id === operation.cabinetId)?.name,
      keyName: keyName ?? operation.baseFields?.name,
      server: operation.type === 'checkout' ? operation.overlap : undefined,
    };
  });
}

// Return null if the operation reviewed by the user no longer matches the stored queue.
export function resolveConflict(
  queue: OfflineOperation[],
  id: string,
  resolution: ConflictResolution,
  state?: {
    cabinets: Pick<AppState['cabinets'][number], 'id' | 'name' | 'version'>[];
    slots: AppState['slots'];
    keys: AppState['keys'];
  },
) {
  const target = conflictRoots(queue).find(op => op.id === id);
  if (!target) return null;
  if (resolution.type === 'discard') {
    const remaining = queue.filter(other => other !== target && !dependsOn(target, other));
    if (queue.length - remaining.length !== 1 + resolution.expectedDependentCount) return null;
    return remaining;
  }
  const pending = { status: 'pending' as const, conflictCode: undefined };
  if (resolution.type === 'retry') {
    return queue.map(op => op === target ? { ...op, ...pending } : op);
  }
  if (resolution.type === 'move') {
    if (target.type !== 'add_key' || target.conflictCode !== 'SLOT_OCCUPIED' ||
        !state?.slots.some(slot => slot.cabinetId === target.cabinetId && slot.id === resolution.slotId && !slot.keyId)) {
      return null;
    }
    return queue.map(op => op === target
      ? { ...target, ...pending, input: { ...target.input, slotId: resolution.slotId } } : op);
  }
  if (resolution.type === 'keep') {
    const cabinet = state?.cabinets.find(c => c.id === target.cabinetId);
    if (target.conflictCode !== 'EDIT_CONFLICT' || cabinet?.version !== resolution.expectedVersion) return null;
    const expectedVersion = cabinet.version;
    if (target.type === 'rename_cabinet') {
      return queue.map(op => op === target ? {
        ...target, ...pending, baseFields: { name: cabinet.name }, baseCabinetVersion: expectedVersion,
        input: { ...target.input, expectedVersion },
      } : op);
    }
    if (target.type !== 'update_key') return null;
    const key = state?.keys.find(k => k.id === target.keyId && k.cabinetId === target.cabinetId);
    if (!key) return null;
    const input = { ...target.input, expectedVersion };
    // The edit form can submit both fields even when only one changed.
    if (input.name === target.baseFields?.name) delete input.name;
    if (input.note === target.baseFields?.note) delete input.note;
    return queue.map(op => op === target ? {
      ...target, ...pending, baseFields: { name: key.name, note: key.note }, baseCabinetVersion: expectedVersion, input,
    } : op);
  }
  if (target.type !== 'checkout') return null;
  const returned = pairedReturn(target, queue);
  if (Boolean(returned) !== Boolean(resolution.returnedAt)) return null;
  const correction = {
    originalCheckedOutAt: target.correction?.originalCheckedOutAt ?? target.input.checkedOutAt ?? target.createdAt,
    originalReturnedAt: target.correction?.originalReturnedAt ?? returned?.input.returnedAt ?? returned?.createdAt,
    reason: resolution.reason.trim(),
  };
  return queue.map((op): OfflineOperation => {
    if (op === target) {
      return {
        ...target, ...pending, correction, overlap: undefined,
        input: { ...target.input, checkedOutAt: resolution.checkedOutAt },
      };
    }
    if (returned && op === returned) {
      return { ...returned, ...pending, input: { ...returned.input, returnedAt: resolution.returnedAt } };
    }
    return op;
  });
}

// Destructive cabinet commands are ordering barriers. A single key failure must
// not keep an independent slot or key in the same shared cabinet from syncing.
export function blocksOperation(blocked: OfflineOperation, next: OfflineOperation) {
  if (blocked.cabinetId !== next.cabinetId) return false;
  if (blocked.type === 'delete_cabinet' || blocked.type === 'delete_cabinet_keys' ||
      next.type === 'delete_cabinet' || next.type === 'delete_cabinet_keys') return true;
  if (blocked.type === 'rename_cabinet' || next.type === 'rename_cabinet') return blocked.type === next.type;
  if (blocked.type === 'add_key') {
    return next.type === 'add_key' ? blocked.input.slotId === next.input.slotId : dependsOn(blocked, next);
  }
  if (next.type === 'add_key') return false;
  if (blocked.type === 'checkout' && blocked.conflictCode === 'LOAN_TIME_OVERLAP') {
    // Each loan is independently validated by the server. Keep only its own
    // return and destructive actions waiting while this interval is disputed.
    return dependsOn(blocked, next) || (next.type === 'delete_key' && next.keyId === blocked.keyId);
  }
  return blocked.keyId === next.keyId;
}

import type { CabinetEvent, Key } from '@uniclife/shared';

import { ApiError } from '../src/api/client';
import type { OfflineOperation } from '../src/api/offline-storage';
import { conflictRoots, resolveConflict } from '../src/app-state/offline-conflicts';
import { applyReceipt, resolveOperationIds } from '../src/app-state/offline-receipt';
import { replayOfflineOperations } from '../src/app-state/offline-replay';
import type { AppState } from '../src/app-state/types';

jest.mock('@/api/config', () => ({
  apiConfig: { appEnvironment: 'dev', baseUrl: 'http://127.0.0.1:4000/api/v1' },
}));

jest.mock('@/i18n', () => ({
  translate: (key: string) => key,
}));

type ReplayOptions = Parameters<typeof replayOfflineOperations>[0];
type QueuedOperation<T extends OfflineOperation['type']> = Extract<OfflineOperation, { type: T }>;

const token = 'test-session';
const cabinetId = 'cabinet-offline';
const otherCabinetId = 'cabinet-other';
const actorUserId = 'user-offline';
const createdAt = '2026-12-14T07:30:00.000Z';
const addRequestId = 'request-offline-add';
const checkoutRequestId = 'request-offline-checkout';
const localKeyId = `local-key-${addRequestId}`;
const localLoanId = `local-loan-${checkoutRequestId}`;
const serverKeyId = 'key-server';
const serverLoanId = 'loan-server';
const slotId = 'slot-offline';

function queued(id: string, expectedVersion = 4) {
  return {
    id,
    actorUserId,
    cabinetId,
    createdAt,
    baseCabinetVersion: expectedVersion,
    status: 'pending' as const,
    input: { requestId: id, expectedVersion },
  };
}

function addKey(): QueuedOperation<'add_key'> {
  const operation = queued(addRequestId);
  return { ...operation, type: 'add_key', input: { ...operation.input, slotId, name: 'Workshop', note: '' } };
}

function checkoutKey(keyId = localKeyId): QueuedOperation<'checkout'> {
  const operation = queued(checkoutRequestId, 5);
  return {
    ...operation,
    type: 'checkout',
    keyId,
    input: { ...operation.input, borrowerName: 'Alex', checkedOutAt: createdAt },
  };
}

function returnKey(keyId: string, loanId?: string): QueuedOperation<'return'> {
  const operation = queued('request-offline-return', 6);
  return {
    ...operation,
    type: 'return',
    keyId,
    input: { ...operation.input, loanId, returnedAt: '2026-12-14T07:35:00.000Z' },
  };
}

function updateKey(keyId = localKeyId): QueuedOperation<'update_key'> {
  const operation = queued('request-offline-update', 7);
  return { ...operation, type: 'update_key', keyId, input: { ...operation.input, note: 'Top drawer' } };
}

function deleteKey(keyId = localKeyId): QueuedOperation<'delete_key'> {
  return { ...queued('request-offline-delete', 8), type: 'delete_key', keyId };
}

function renameCabinet(id: string, targetCabinetId: string): QueuedOperation<'rename_cabinet'> {
  const operation = queued(id);
  return {
    ...operation,
    type: 'rename_cabinet',
    cabinetId: targetCabinetId,
    input: { ...operation.input, name: 'Renamed cabinet' },
  };
}

const serverKey: Key = {
  id: serverKeyId,
  cabinetId,
  slotId,
  name: 'Workshop',
  note: '',
  status: 'available',
  createdAt,
  updatedAt: createdAt,
};

const checkoutEvent: CabinetEvent = {
  id: 'event-server-checkout',
  actorId: actorUserId,
  cabinetId,
  keyId: serverKeyId,
  type: 'checkout',
  occurredAt: createdAt,
  reversible: false,
  relatedLoanId: serverLoanId,
  summaryData: {},
};

function setup() {
  const api = {
    addKey: jest.fn().mockResolvedValue({ key: serverKey, cabinetVersion: 5 }),
    updateKey: jest.fn().mockResolvedValue({
      key: { ...serverKey, note: 'Top drawer' },
      cabinetVersion: 8,
    }),
    deleteKey: jest.fn().mockResolvedValue({ deleted: true, cabinetVersion: 9 }),
    syncLoan: jest.fn().mockResolvedValue({ loanId: serverLoanId }),
    returnKey: jest.fn().mockResolvedValue({
      key: serverKey,
      event: { ...checkoutEvent, id: 'event-server-return', type: 'return' },
      cabinetVersion: 7,
    }),
    renameCabinet: jest.fn().mockResolvedValue({
      id: otherCabinetId,
      skuId: 'sku-offline',
      deviceUuid: '5472b808-8641-48c6-a35c-f3da0ef0354b',
      name: 'Renamed cabinet',
      location: '',
      timeZone: 'Asia/Shanghai',
      status: 'online',
      lastSyncedAt: createdAt,
      createdAt,
      version: 5,
    }),
    deleteCabinetKeys: jest.fn(),
    deleteCabinet: jest.fn(),
    getKeyCreationResult: jest.fn().mockResolvedValue({ keyId: serverKeyId }),
    getCheckoutResult: jest.fn().mockResolvedValue({ loanId: serverLoanId, keyId: serverKeyId }),
    getCabinet: jest.fn().mockResolvedValue({ cabinet: { id: cabinetId, version: 10 }, keys: [serverKey] }),
  } satisfies jest.Mocked<ReplayOptions['api']>;
  const persist = jest.fn<Promise<void>, Parameters<ReplayOptions['persist']>>().mockResolvedValue();
  const replay = (
    operations: OfflineOperation[],
    options: Pick<ReplayOptions, 'legacyReturnLoanIds' | 'shouldContinue' | 'onlyId'> = {},
  ) => replayOfflineOperations({ ...options, operations, api, token, persist });

  return { api, persist, replay };
}

describe('offline synchronization replay', () => {
  it('remaps an offline addition and checkout before editing, returning, or deleting the same key', async () => {
    const { api, persist, replay } = setup();
    const add = addKey();
    const checkout = checkoutKey();
    const returned = returnKey(localKeyId, localLoanId);
    const update = updateKey();
    const remove = deleteKey();

    const result = await replay([add, checkout, returned, update, remove]);

    expect(result).toEqual({ operations: [], retryPending: false, hadProgress: true });
    expect(api.addKey).toHaveBeenCalledWith(token, cabinetId, add.input);
    expect(api.syncLoan).toHaveBeenCalledWith(token, serverKeyId, {
      checkout: checkout.input,
      returned: { requestId: returned.id, returnedAt: returned.input.returnedAt },
    });
    expect(api.returnKey).not.toHaveBeenCalled();
    expect(api.updateKey).toHaveBeenCalledWith(token, serverKeyId, update.input);
    expect(api.deleteKey).toHaveBeenCalledWith(token, serverKeyId, remove.input);
    expect(api.getKeyCreationResult).not.toHaveBeenCalled();
    expect(api.getCheckoutResult).not.toHaveBeenCalled();
    expect(persist).toHaveBeenNthCalledWith(1, [
      { ...checkout, keyId: serverKeyId },
      { ...returned, keyId: serverKeyId },
      { ...update, keyId: serverKeyId },
      { ...remove, keyId: serverKeyId },
    ], { operation: add, key: serverKey, cabinetVersion: 5 });
    expect(persist).toHaveBeenNthCalledWith(2, [
      { ...update, keyId: serverKeyId },
      { ...remove, keyId: serverKeyId },
    ], {
      operation: { ...checkout, keyId: serverKeyId },
      loanId: serverLoanId,
      returned: { ...returned, keyId: serverKeyId },
    });
  });

  it('remaps a later edit and return without reopening the loan or losing local changes', async () => {
    const { api, persist, replay } = setup();
    const returned = returnKey(localKeyId, localLoanId);
    const updatedAt = returned.input.returnedAt!;
    const editedKey = { ...serverKey, id: localKeyId, note: 'Top drawer', updatedAt };
    const event = { ...checkoutEvent, id: 'local-checkout', keyId: localKeyId, relatedLoanId: localLoanId };
    const loan = {
      id: localLoanId, keyId: localKeyId, cabinetId, borrowerName: 'Alex', operatorId: actorUserId,
      checkedOutAt: createdAt, checkoutEventId: event.id, status: 'returned' as const, returnedAt: updatedAt,
      returnOperatorId: actorUserId, returnEventId: 'local-return',
    };
    let state: AppState = {
      hydrated: true, workspaceRefreshing: false, currentUserId: actorUserId, currentUser: null,
      sessionStatus: 'authenticated', online: true, offlineMode: false, offlineSyncStatus: 'syncing',
      offlineSnapshotAt: createdAt, offlinePendingCount: 4, offlineConflictCount: 0, offlineRetryPending: true,
      now: updatedAt, version: 8, users: [], skus: [], qrs: [], memberships: [], feedbackThreads: [],
      cabinets: [{
        id: cabinetId, skuId: 'sku-offline', deviceUuid: '5472b808-8641-48c6-a35c-f3da0ef0354b',
        name: 'Workshop', location: '', timeZone: 'Asia/Shanghai', status: 'online',
        lastSyncedAt: createdAt, createdAt, version: 8,
      }],
      slots: [{ id: slotId, cabinetId, position: 1, keyId: localKeyId }],
      keys: [editedKey], loans: [loan],
      events: [event, { ...event, id: loan.returnEventId, type: 'return', occurredAt: updatedAt }],
    };
    // The return and edit were saved after replay read its queue.
    const saveReceipt: ReplayOptions['persist'] = async (_remaining, receipt) => {
      if (receipt) state = applyReceipt(state, receipt);
    };
    persist.mockImplementation(saveReceipt);
    await replay([addKey(), checkoutKey()]);

    expect(persist).toHaveBeenNthCalledWith(2, [], {
      operation: checkoutKey(serverKeyId), loanId: serverLoanId, returned: undefined,
    });
    expect(state.cabinets[0].version).toBe(8);
    expect(state.keys).toEqual([{ ...editedKey, id: serverKeyId }]);
    expect(state.slots[0].keyId).toBe(serverKeyId);
    expect(state.loans).toEqual([{ ...loan, id: serverLoanId, keyId: serverKeyId }]);
    expect(state.events).toMatchObject([
      { keyId: serverKeyId, relatedLoanId: serverLoanId },
      { keyId: serverKeyId, relatedLoanId: serverLoanId },
    ]);
    const next = [returned, updateKey()].map(op => resolveOperationIds(op, state.syncedIds));
    expect(next).toEqual([returnKey(serverKeyId, serverLoanId), updateKey(serverKeyId)]);
    await replay(next);
    expect(api.returnKey).toHaveBeenCalledWith(token, serverKeyId, returnKey(serverKeyId, serverLoanId).input);
    expect(api.getKeyCreationResult).not.toHaveBeenCalled();
    expect(api.getCheckoutResult).not.toHaveBeenCalled();
  });

  it('does not remap a matching temporary ID belonging to another cabinet or account', async () => {
    const { persist, replay } = setup();
    const add = addKey();
    const otherCabinet = { ...checkoutKey(), cabinetId: otherCabinetId };
    const otherUser = { ...updateKey(), actorUserId: 'other-user' };
    const result = await replay([add, otherCabinet, otherUser], { onlyId: add.id });
    expect(result.operations).toEqual([otherCabinet, otherUser]);
    expect(persist).toHaveBeenCalledWith([otherCabinet, otherUser], {
      operation: add, key: serverKey, cabinetVersion: 5,
    });
  });

  it('resumes from the persisted key remap after the next request times out', async () => {
    const { api, persist, replay } = setup();
    const checkout = checkoutKey();
    api.syncLoan.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Timed out'));

    const interrupted = await replay([addKey(), checkout]);

    expect(interrupted).toMatchObject({
      operations: [{ ...checkout, keyId: serverKeyId }],
      retryPending: true,
      hadProgress: true,
    });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith(interrupted.operations, {
      operation: addKey(), key: serverKey, cabinetVersion: 5,
    });
    const [savedOperations] = persist.mock.calls.at(-1)!;
    const restarted = await replay(savedOperations);

    expect(restarted.operations).toEqual([]);
    expect(api.addKey).toHaveBeenCalledTimes(1);
    expect(api.syncLoan).toHaveBeenNthCalledWith(2, token, serverKeyId, { checkout: checkout.input });
  });

  it('stops before using a remap that could not be persisted', async () => {
    const { api, persist, replay } = setup();
    const storageError = new Error('Local storage could not write the queue');
    persist.mockRejectedValueOnce(storageError);

    await expect(replay([addKey(), checkoutKey()])).rejects.toBe(storageError);
    expect(api.syncLoan).not.toHaveBeenCalled();
  });

  it('recovers a previously conflicted local key through the original creation request', async () => {
    const { api, replay } = setup();
    const update = {
      ...updateKey(),
      status: 'conflict' as const,
      conflictCode: 'KEY_NOT_FOUND',
    };

    const result = await replay([update]);

    expect(api.getKeyCreationResult).toHaveBeenCalledWith(token, cabinetId, addRequestId);
    expect(api.updateKey).toHaveBeenCalledWith(token, serverKeyId, update.input);
    expect(api.addKey).not.toHaveBeenCalled();
    expect(result.operations).toEqual([]);
  });

  it('uses the captured identity of an existing loan rather than choosing a new loan', async () => {
    const { api, replay } = setup();
    const operation = returnKey(serverKeyId, 'loan-existing');

    const result = await replay([operation]);

    expect(api.returnKey).toHaveBeenCalledWith(token, serverKeyId, {
      ...operation.input,
      loanId: 'loan-existing',
    });
    expect(api.getCheckoutResult).not.toHaveBeenCalled();
    expect(result.operations).toEqual([]);
  });

  it('keeps the same loan guard when retrying a version conflict', async () => {
    const { api, replay } = setup();
    const operation = returnKey(serverKeyId, 'loan-existing');
    api.returnKey.mockRejectedValueOnce(
      new ApiError(409, 'VERSION_CONFLICT', 'Version changed', { actualVersion: 9 }),
    );

    const result = await replay([operation]);

    expect(api.returnKey).toHaveBeenNthCalledWith(1, token, serverKeyId, operation.input);
    expect(api.returnKey).toHaveBeenNthCalledWith(2, token, serverKeyId, {
      ...operation.input,
      expectedVersion: 9,
    });
    expect(result.operations).toEqual([]);
  });

  it('rechecks old availability conflicts as a single complete interval, retaining the original times', async () => {
    const { api, persist, replay } = setup();
    const checkout = { ...checkoutKey(serverKeyId), status: 'conflict' as const, conflictCode: 'KEY_NOT_AVAILABLE' };
    const returned = returnKey(serverKeyId, localLoanId);
    delete checkout.input.checkedOutAt;
    const result = await replay([checkout, returned]);
    expect(result.operations).toEqual([]);
    expect(api.syncLoan).toHaveBeenCalledWith(token, serverKeyId, {
      checkout: { ...checkout.input, checkedOutAt: checkout.createdAt },
      returned: { requestId: returned.id, returnedAt: returned.input.returnedAt },
    });
    expect(persist.mock.calls).toEqual([[[], { operation: checkout, loanId: serverLoanId, returned }]]);
    expect(api.returnKey).not.toHaveBeenCalled();
  });

  it('keeps a pair together while another key in the same cabinet and a different cabinet sync', async () => {
    const { api, replay } = setup();
    const overlap = { checkedOutAt: createdAt, operatorId: 'another-user' };
    const checkout = checkoutKey(serverKeyId);
    const returned = returnKey(serverKeyId, localLoanId);
    const other = updateKey('independent-key');
    const rename = renameCabinet('request-offline-rename-other', otherCabinetId);
    api.syncLoan.mockRejectedValueOnce(new ApiError(409, 'LOAN_TIME_OVERLAP', 'Overlap', overlap));
    const { operations } = await replay([checkout, other, returned, rename]);
    expect(operations).toEqual([
      { ...checkout, status: 'conflict', conflictCode: 'LOAN_TIME_OVERLAP', overlap }, returned,
    ]);
    expect(api.returnKey).not.toHaveBeenCalled();
    expect(api.updateKey).toHaveBeenCalledTimes(1);
    expect(api.renameCabinet).toHaveBeenCalledTimes(1);
    await replay(operations);
    expect(api.syncLoan).toHaveBeenCalledTimes(1);
    expect(resolveConflict(operations, checkout.id, { type: 'discard', expectedDependentCount: 0 })).toBeNull();
    expect(resolveConflict(operations, checkout.id, { type: 'discard', expectedDependentCount: 1 })).toEqual([]);
    const corrected = resolveConflict(operations, checkout.id, {
      type: 'correct', checkedOutAt: '2026-12-14T07:00:00.000Z', returnedAt: createdAt, reason: 'Verified',
    })!;
    expect((await replay(corrected)).operations).toEqual([]);
    expect(api.syncLoan).toHaveBeenLastCalledWith(token, serverKeyId, {
      checkout: { ...checkout.input, checkedOutAt: '2026-12-14T07:00:00.000Z' },
      returned: { requestId: returned.id, returnedAt: createdAt },
      correction: { originalCheckedOutAt: createdAt, originalReturnedAt: returned.input.returnedAt, reason: 'Verified' },
    });
  });

  it('uses explicit identity for each of several nonadjacent local loans', async () => {
    const { api, replay } = setup();
    const a = checkoutKey(serverKeyId);
    const secondId = 'request-other-checkout';
    const b = { ...a, id: secondId, input: { ...a.input, requestId: secondId, checkedOutAt: '2026-12-14T08:00:00.000Z' } };
    const earlierReturn = returnKey(serverKeyId, localLoanId);
    const laterReturn = { ...returnKey(serverKeyId, 'local-loan-' + secondId), id: 'request-other-return' };
    laterReturn.input.requestId = laterReturn.id;
    laterReturn.input.returnedAt = '2026-12-14T09:00:00.000Z';
    const result = await replay([a, updateKey('other-key'), earlierReturn, b, laterReturn]);
    expect(result.operations).toEqual([]);
    expect(api.syncLoan.mock.calls.map(call => call[2].returned.requestId)).toEqual([earlierReturn.id, laterReturn.id]);
  });

  it('only discards the selected addition and operations that reference its temporary key', () => {
    const addition = { ...addKey(), status: 'conflict' as const, conflictCode: 'SLOT_OCCUPIED' };
    const other = { ...updateKey(serverKeyId), status: 'conflict' as const };
    const queue = [addition, { ...checkoutKey(), status: 'conflict' as const }, returnKey(localKeyId, localLoanId), other];
    expect(conflictRoots(queue)).toEqual([addition, other]);
    expect(resolveConflict(queue, addition.id, { type: 'discard', expectedDependentCount: 2 })).toEqual([other]);
  });

  it('keeps an independent later loan of the same key moving while a previous interval is disputed', async () => {
    const { api, replay } = setup();
    const a = checkoutKey(serverKeyId);
    const disputed = [a, returnKey(serverKeyId, localLoanId)];
    const later = { ...a, id: 'independent-checkout', input: {
      ...a.input, requestId: 'independent-checkout', checkedOutAt: '2026-12-14T12:00:00.000Z',
    } };
    api.syncLoan.mockRejectedValueOnce(new ApiError(409, 'LOAN_TIME_OVERLAP', 'Overlap'));
    const { operations } = await replay([...disputed, later]);
    expect(api.syncLoan).toHaveBeenCalledTimes(2);
    expect(operations).toEqual([{ ...a, status: 'conflict', conflictCode: 'LOAN_TIME_OVERLAP' }, disputed[1]]);
    expect(api.returnKey).not.toHaveBeenCalled();
  });

  it('moves an occupied-slot addition to a free slot, remapping its dependent loan in the same save', async () => {
    const { api, persist, replay } = setup();
    const addition = { ...addKey(), status: 'conflict' as const, conflictCode: 'SLOT_OCCUPIED' };
    const checkout = checkoutKey();
    const queue = [addition, checkout];
    const free = { id: 'empty-slot', cabinetId, keyId: null, position: 2 };
    const state = { cabinets: [], keys: [], slots: [free] };
    expect(resolveConflict(queue, addition.id, { type: 'move', slotId }, state)).toBeNull();
    const moved = resolveConflict(queue, addition.id, { type: 'move', slotId: free.id }, state)!;
    const movedKey = { ...serverKey, slotId: free.id };
    api.addKey.mockResolvedValueOnce({ key: movedKey, cabinetVersion: 5 });
    await replay(moved, { onlyId: addition.id });
    expect(api.addKey).toHaveBeenCalledWith(token, cabinetId, { ...addition.input, slotId: free.id });
    expect(api.syncLoan).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledWith([{ ...checkout, keyId: serverKeyId }], {
      operation: moved[0], key: movedKey, cabinetVersion: 5,
    });
  });

  it('checks the version the user saw before keeping an edit and leaves other fields alone', () => {
    const target = {
      ...updateKey(serverKeyId), status: 'conflict' as const, conflictCode: 'EDIT_CONFLICT',
      baseFields: { name: 'Base', note: 'Old note' },
    };
    target.input.name = 'Base';
    const state = {
      cabinets: [{ id: cabinetId, name: 'Shared', version: 12 }],
      keys: [{ ...serverKey, note: 'New remote note' }], slots: [],
    };
    expect(resolveConflict([target], target.id, { type: 'keep', expectedVersion: 11 }, state)).toBeNull();
    const resolved = resolveConflict([target], target.id, { type: 'keep', expectedVersion: 12 }, state)!;
    expect(resolved[0].input).toEqual({ requestId: target.id, note: 'Top drawer', expectedVersion: 12 });
  });

  it('keeps both operations during an API rollout or timeout and does not issue a standalone return', async () => {
    const { api, replay } = setup();
    const queued = [checkoutKey(serverKeyId), returnKey(serverKeyId, localLoanId)];
    for (const failure of [new ApiError(404, 'REQUEST_FAILED', 'No route'), new ApiError(0, 'REQUEST_TIMEOUT', 'Timeout')]) {
      api.syncLoan.mockRejectedValueOnce(failure);
      await expect(replay(queued)).resolves.toMatchObject({ operations: queued, retryPending: true });
    }
    expect(api.returnKey).not.toHaveBeenCalled();
  });

  it('preserves a remote rename when only the note was edited locally', async () => {
    const { api, replay } = setup();
    const edit = { ...updateKey(serverKeyId), baseFields: { name: 'Original', note: '' } };
    edit.input.name = 'Original';
    api.updateKey.mockRejectedValueOnce(new ApiError(409, 'VERSION_CONFLICT', 'Changed', { actualVersion: 9 }));
    expect((await replay([edit])).operations).toEqual([]);
    expect(api.updateKey).toHaveBeenLastCalledWith(token, serverKeyId, {
      requestId: edit.id, expectedVersion: 10, note: 'Top drawer',
    });
  });

  it('checks field values even if a projected version matches the server after an unrelated write', async () => {
    const { api, replay } = setup();
    for (const change of [updateKey(serverKeyId), deleteKey(serverKeyId)]) {
      if (change.type === 'update_key') change.input.name = 'Mine';
      const method = change.type === 'update_key' ? api.updateKey : api.deleteKey;
      api.getCabinet.mockResolvedValueOnce({ cabinet: { id: cabinetId, version: change.baseCabinetVersion }, keys: [serverKey] });
      const result = await replay([{ ...change, baseFields: { name: 'Original', note: '' } }]);
      expect(result.operations[0]).toMatchObject({ conflictCode: 'EDIT_CONFLICT' });
      expect(method).not.toHaveBeenCalled();
    }
  });

  it('keeps the conflict when the field changes again after confirmation and before saving', async () => {
    const { api, replay } = setup();
    const change = { ...updateKey(serverKeyId), baseFields: { name: serverKey.name, note: '' } };
    api.getCabinet.mockResolvedValueOnce({ cabinet: { id: cabinetId, version: 10 }, keys: [serverKey] })
      .mockResolvedValueOnce({ cabinet: { id: cabinetId, version: 11 }, keys: [{ ...serverKey, note: 'New remote note' }] });
    api.updateKey.mockRejectedValueOnce(new ApiError(409, 'VERSION_CONFLICT', 'Changed', { actualVersion: 11 }));
    const result = await replay([change]);
    expect(result.operations[0]).toMatchObject({ conflictCode: 'EDIT_CONFLICT' });
    expect(api.updateKey).toHaveBeenCalledTimes(1);
  });

  it('recovers the expected loan for an older return through its persisted checkout identity', async () => {
    const { api, replay } = setup();
    const operation = returnKey(serverKeyId);

    const result = await replay([operation], { legacyReturnLoanIds: new Map([[operation.id, localLoanId]]) });

    expect(api.getCheckoutResult).toHaveBeenCalledWith(token, cabinetId, checkoutRequestId);
    expect(api.returnKey).toHaveBeenCalledWith(token, serverKeyId, {
      ...operation.input,
      loanId: serverLoanId,
    });
    expect(result.operations).toEqual([]);
  });

  it('keeps an older return in conflict when its intended loan cannot be identified', async () => {
    const { api, replay } = setup();
    const operation = returnKey(serverKeyId);

    const result = await replay([operation]);

    expect(api.returnKey).not.toHaveBeenCalled();
    expect(result.operations).toEqual([expect.objectContaining({
      id: operation.id,
      status: 'conflict',
    })]);
  });

  it('does not send a return when the checkout lookup identifies a different key', async () => {
    const { api, replay } = setup();
    const operation = returnKey(serverKeyId, localLoanId);
    api.getCheckoutResult.mockResolvedValueOnce({ keyId: 'unrelated-server-key', loanId: serverLoanId });

    const result = await replay([operation]);

    expect(api.returnKey).not.toHaveBeenCalled();
    expect(result.operations).toEqual([expect.objectContaining({
      id: operation.id,
      status: 'conflict',
    })]);
  });

  it('replays an independent cabinet while preserving the blocked cabinet’s order', async () => {
    const { api, replay } = setup();
    const blocked = checkoutKey(serverKeyId);
    const dependent = updateKey(serverKeyId);
    const independent = renameCabinet('request-offline-rename-independent', otherCabinetId);
    api.syncLoan.mockRejectedValueOnce(new ApiError(409, 'KEY_NOT_AVAILABLE', 'Already borrowed'));

    const result = await replay([blocked, dependent, independent]);

    expect(api.renameCabinet).toHaveBeenCalledTimes(1);
    expect(api.renameCabinet).toHaveBeenCalledWith(token, otherCabinetId, independent.input);
    expect(api.updateKey).not.toHaveBeenCalled();
    expect(result.operations).toEqual([
      { ...blocked, status: 'conflict', conflictCode: 'KEY_NOT_AVAILABLE' },
      dependent,
    ]);
  });

  it.each([
    [0, 'OFFLINE'],
    [429, 'RATE_LIMITED'],
    [503, 'SERVICE_UNAVAILABLE'],
    [409, 'REQUEST_IN_PROGRESS'],
  ])('preserves pending work after a transient %s %s response', async (status, code) => {
    const { api, replay } = setup();
    const operations = [
      checkoutKey(serverKeyId),
      renameCabinet('request-offline-rename-later', otherCabinetId),
    ];
    const retryError = new ApiError(status, code, 'Retry later');
    api.syncLoan.mockRejectedValueOnce(retryError);

    await expect(replay(operations)).resolves.toEqual({
      operations,
      retryPending: true,
      retryError,
      hadProgress: false,
    });
    expect(api.renameCabinet).not.toHaveBeenCalled();
  });

  it('keeps an edit pending when its read-only remap lookup is temporarily unavailable', async () => {
    const { api, replay } = setup();
    const operation = updateKey();
    const retryError = new ApiError(503, 'SERVICE_UNAVAILABLE', 'Retry later');
    api.getKeyCreationResult.mockRejectedValueOnce(retryError);

    await expect(replay([operation])).resolves.toEqual({
      operations: [operation],
      retryPending: true,
      retryError,
      hadProgress: false,
    });
    expect(api.updateKey).not.toHaveBeenCalled();
  });

  it('treats deletion of a missing server key as already satisfied', async () => {
    const { api, replay } = setup();
    const operation = deleteKey(serverKeyId);
    api.deleteKey.mockRejectedValueOnce(new ApiError(404, 'KEY_NOT_FOUND', 'Key deleted'));

    await expect(replay([operation])).resolves.toEqual({
      operations: [],
      retryPending: false,
      hadProgress: true,
    });
    expect(api.getKeyCreationResult).not.toHaveBeenCalled();
  });

  it('keeps a deletion in conflict when its local key id cannot be resolved', async () => {
    const { api, replay } = setup();
    const operation = deleteKey();
    api.getKeyCreationResult.mockRejectedValueOnce(
      new ApiError(404, 'KEY_CREATION_RESULT_NOT_FOUND', 'Creation result unavailable'),
    );

    const result = await replay([operation]);

    expect(api.deleteKey).not.toHaveBeenCalled();
    expect(result.operations).toEqual([expect.objectContaining({
      id: operation.id,
      status: 'conflict',
    })]);
  });

  it('propagates an expired session without converting queued operations to conflicts', async () => {
    const { api, persist, replay } = setup();
    const expiration = new ApiError(401, 'SESSION_EXPIRED', 'Session expired');
    api.getKeyCreationResult.mockRejectedValueOnce(expiration);

    await expect(replay([updateKey()])).rejects.toBe(expiration);
    expect(api.updateKey).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });
});

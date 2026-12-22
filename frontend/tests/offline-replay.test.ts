import type { CabinetEvent, Key } from '@uniclife/shared';

import { ApiError } from '../src/api/client';
import type { OfflineOperation } from '../src/api/offline-storage';
import { replayOfflineOperations } from '../src/app-state/offline-replay';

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
    checkoutKey: jest.fn().mockResolvedValue({
      key: { ...serverKey, status: 'borrowed' },
      event: checkoutEvent,
      cabinetVersion: 6,
    }),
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
    listKeyReturnEvents: jest.fn().mockResolvedValue({ items: [] }),
  } satisfies jest.Mocked<ReplayOptions['api']>;
  const persist = jest.fn<Promise<void>, [OfflineOperation[]]>().mockResolvedValue();
  const replay = (
    operations: OfflineOperation[],
    options: Pick<ReplayOptions, 'legacyReturnLoanIds' | 'retryConflicts' | 'shouldContinue'> = {},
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
    expect(api.checkoutKey).toHaveBeenCalledWith(token, serverKeyId, checkout.input);
    expect(api.returnKey).toHaveBeenCalledWith(token, serverKeyId, {
      ...returned.input,
      loanId: serverLoanId,
    });
    expect(api.updateKey).toHaveBeenCalledWith(token, serverKeyId, update.input);
    expect(api.deleteKey).toHaveBeenCalledWith(token, serverKeyId, remove.input);
    expect(api.getKeyCreationResult).not.toHaveBeenCalled();
    expect(api.getCheckoutResult).not.toHaveBeenCalled();
    expect(persist).toHaveBeenNthCalledWith(1, [
      { ...checkout, keyId: serverKeyId },
      { ...returned, keyId: serverKeyId },
      { ...update, keyId: serverKeyId },
      { ...remove, keyId: serverKeyId },
    ]);
    expect(persist).toHaveBeenNthCalledWith(2, [
      { ...returned, keyId: serverKeyId, input: { ...returned.input, loanId: serverLoanId } },
      { ...update, keyId: serverKeyId },
      { ...remove, keyId: serverKeyId },
    ]);
  });

  it('resumes from the persisted key remap after the next request times out', async () => {
    const { api, persist, replay } = setup();
    const checkout = checkoutKey();
    api.checkoutKey.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'Timed out'));

    const interrupted = await replay([addKey(), checkout]);

    expect(interrupted).toMatchObject({
      operations: [{ ...checkout, keyId: serverKeyId }],
      retryPending: true,
      hadProgress: true,
    });
    const [savedOperations] = persist.mock.calls.at(-1)!;
    const restarted = await replay(savedOperations);

    expect(restarted.operations).toEqual([]);
    expect(api.addKey).toHaveBeenCalledTimes(1);
    expect(api.checkoutKey).toHaveBeenNthCalledWith(2, token, serverKeyId, checkout.input);
  });

  it('stops before using a remap that could not be persisted', async () => {
    const { api, persist, replay } = setup();
    const storageError = new Error('Local storage could not write the queue');
    persist.mockRejectedValueOnce(storageError);

    await expect(replay([addKey(), checkoutKey()])).rejects.toBe(storageError);
    expect(api.checkoutKey).not.toHaveBeenCalled();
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

  it.each<[string, CabinetEvent[]]>([
    ['no return', []],
    ['an earlier return', [{ ...checkoutEvent, type: 'return', occurredAt: '2026-12-14T07:29:00.000Z' }]],
    ['a return at the same time', [{ ...checkoutEvent, type: 'return' }]],
  ])('rebases a checkout after a cabinet version conflict with %s for that key', async (_label, items) => {
    const { api, replay } = setup();
    const operation = checkoutKey(serverKeyId);
    api.checkoutKey.mockRejectedValueOnce(
      new ApiError(409, 'VERSION_CONFLICT', 'Version changed', { actualVersion: 9 }),
    );
    api.listKeyReturnEvents.mockResolvedValueOnce({ items });

    const result = await replay([operation]);

    expect(api.listKeyReturnEvents).toHaveBeenCalledWith(token, cabinetId, serverKeyId);
    expect(api.checkoutKey).toHaveBeenNthCalledWith(2, token, serverKeyId, { ...operation.input, expectedVersion: 9 });
    expect(result.operations).toEqual([]);
  });

  it('rebases a later checkout when the time field and the preceding return are in the same minute', async () => {
    const { api, replay } = setup();
    const operation = { ...checkoutKey(serverKeyId), createdAt: '2026-12-14T07:30:45.000Z' };
    api.checkoutKey.mockRejectedValueOnce(
      new ApiError(409, 'VERSION_CONFLICT', 'Version changed', { actualVersion: 9 }),
    );
    api.listKeyReturnEvents.mockResolvedValueOnce({
      items: [{ ...checkoutEvent, type: 'return', occurredAt: '2026-12-14T07:30:30.000Z' }],
    });

    const result = await replay([operation]);

    expect(result.operations).toEqual([]);
    expect(api.checkoutKey).toHaveBeenNthCalledWith(2, token, serverKeyId, { ...operation.input, expectedVersion: 9 });
  });

  it('keeps a queued checkout conflicted if a return occurred after the queued loan began', async () => {
    const { api, replay, persist } = setup();
    const operation = checkoutKey(serverKeyId);
    delete operation.input.checkedOutAt;
    api.checkoutKey.mockRejectedValueOnce(
      new ApiError(409, 'VERSION_CONFLICT', 'Version changed', { actualVersion: 9 }),
    );
    api.listKeyReturnEvents.mockResolvedValueOnce({
      items: [{ ...checkoutEvent, type: 'return', occurredAt: '2026-12-14T07:35:00.000Z' }],
    });

    const result = await replay([operation]);

    expect(api.checkoutKey).toHaveBeenCalledTimes(1);
    expect(api.listKeyReturnEvents).toHaveBeenCalledWith(token, cabinetId, serverKeyId);
    expect(result.operations).toEqual([{ ...operation, status: 'conflict', conflictCode: 'KEY_NOT_AVAILABLE' }]);
    expect(persist).toHaveBeenCalledWith(result.operations);
  });

  it('does not resend a checkout if synchronization stops during the return lookup', async () => {
    const { api, persist, replay } = setup();
    const operation = checkoutKey(serverKeyId);
    api.checkoutKey.mockRejectedValueOnce(
      new ApiError(409, 'VERSION_CONFLICT', 'Version changed', { actualVersion: 9 }),
    );
    let running = true;
    api.listKeyReturnEvents.mockImplementationOnce(async () => {
      running = false;
      return { items: [] };
    });

    const result = await replay([operation], { shouldContinue: () => running });

    expect(api.checkoutKey).toHaveBeenCalledTimes(1);
    expect(result.operations).toEqual([operation]);
    expect(persist).not.toHaveBeenCalled();
  });

  it('keeps a checkout pending without resending when the return lookup loses connectivity', async () => {
    const { api, replay } = setup();
    const operation = checkoutKey(serverKeyId);
    api.checkoutKey.mockRejectedValueOnce(
      new ApiError(409, 'VERSION_CONFLICT', 'Version changed', { actualVersion: 9 }),
    );
    const error = new ApiError(0, 'OFFLINE', 'No connection');
    api.listKeyReturnEvents.mockRejectedValueOnce(error);

    const result = await replay([operation]);

    expect(api.checkoutKey).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ operations: [operation], retryPending: true, retryError: error });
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

    const result = await replay([operation], { retryConflicts: true });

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
    api.checkoutKey.mockRejectedValueOnce(new ApiError(409, 'KEY_NOT_AVAILABLE', 'Already borrowed'));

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
    api.checkoutKey.mockRejectedValueOnce(retryError);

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

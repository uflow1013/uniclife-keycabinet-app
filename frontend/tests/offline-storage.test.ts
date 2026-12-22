import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  clearOfflineWorkspace,
  loadOfflineMode,
  loadOfflineOutbox,
  loadOfflineServerWorkspaceSnapshot,
  loadOfflineWorkspaceSnapshot,
  OfflineOutboxBlockedError,
  saveOfflineOutbox,
  saveOfflineMode,
  saveOfflineServerWorkspaceSnapshot,
  saveOfflineWorkspaceSnapshot,
  type OfflineOperation,
  type OfflineWorkspaceSnapshot,
} from '../src/api/offline-storage';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const snapshot: OfflineWorkspaceSnapshot = {
  currentUserId: 'user-offline',
  currentUser: null,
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
  syncedAt: '2026-10-19T00:00:00.000Z',
};

const operation: OfflineOperation = {
  id: 'offline-checkout-12345678',
  actorUserId: 'user-offline',
  cabinetId: 'cabinet-offline',
  createdAt: '2026-10-19T00:01:00.000Z',
  baseCabinetVersion: 4,
  status: 'pending',
  type: 'checkout',
  keyId: 'key-offline',
  input: {
    requestId: 'offline-checkout-12345678',
    borrowerName: 'Alex',
    expectedVersion: 4,
  },
};

describe('offline workspace storage', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('keeps snapshots and queues isolated by account', async () => {
    await saveOfflineWorkspaceSnapshot('user-offline', snapshot);
    await saveOfflineOutbox('user-offline', [operation]);

    await expect(loadOfflineWorkspaceSnapshot('user-offline')).resolves.toEqual(snapshot);
    await expect(loadOfflineWorkspaceSnapshot('other-user')).resolves.toBeNull();
    await expect(loadOfflineOutbox('user-offline')).resolves.toEqual([operation]);
    await expect(loadOfflineOutbox('other-user')).resolves.toEqual([]);
  });

  it('keeps edit baselines and loan conflict details across a restart', async () => {
    const queue: OfflineOperation[] = [
      {
        ...operation, type: 'update_key', id: 'edit-request',
        baseFields: { name: 'Original', note: 'Original note' },
        input: { requestId: 'edit-request', name: 'Renamed' },
      },
      {
        ...operation, status: 'conflict', conflictCode: 'LOAN_TIME_OVERLAP',
        correction: { originalCheckedOutAt: operation.createdAt, reason: 'Confirmed time' },
        overlap: { checkedOutAt: operation.createdAt, operatorId: 'other-user' },
      },
    ];
    await saveOfflineOutbox(operation.actorUserId, queue);
    await expect(loadOfflineOutbox(operation.actorUserId)).resolves.toEqual(queue);
  });

  it('discards malformed snapshot data but never treats an unreadable queue as empty', async () => {
    await AsyncStorage.setItem('uniclife.offline-workspace.v1.bad-user', '{bad json');
    await AsyncStorage.setItem('uniclife.offline-outbox.v1.bad-user', JSON.stringify([{ type: 'unknown' }]));

    await expect(loadOfflineWorkspaceSnapshot('bad-user')).resolves.toBeNull();
    await expect(loadOfflineOutbox('bad-user')).rejects.toBeInstanceOf(OfflineOutboxBlockedError);
  });

  it.each([
    '{',
    ' ',
    'null',
    '{"version":2,"operations":[]}',
    JSON.stringify([{ ...operation, type: 'newer_checkout' }]),
    JSON.stringify([{ ...operation, schemaVersion: 2 }]),
    JSON.stringify([{ ...operation, baseFields: { name: 'Original', futureField: true } }]),
    JSON.stringify([{ ...operation, correction: { originalCheckedOutAt: operation.createdAt, reason: 'Confirmed', futureField: true } }]),
    JSON.stringify([{ ...operation, overlap: { checkedOutAt: operation.createdAt, futureField: true } }]),
    JSON.stringify([{ ...operation, input: { ...operation.input, newCondition: true } }]),
    JSON.stringify([{ ...operation, actorUserId: 'other-account' }]),
    JSON.stringify([{ ...operation, id: 'mismatched-id' }]),
    JSON.stringify([operation, operation]),
  ])('protects the whole queue from replacement when the stored format is unsafe (case %#)', async (raw) => {
    const key = 'uniclife.offline-outbox.v1.user-offline';
    await AsyncStorage.setItem(key, raw);
    await expect(loadOfflineOutbox('user-offline')).rejects.toBeInstanceOf(OfflineOutboxBlockedError);
    await expect(saveOfflineOutbox('user-offline', [])).rejects.toBeInstanceOf(OfflineOutboxBlockedError);
    await expect(AsyncStorage.getItem(key)).resolves.toBe(raw);
    await expect(loadOfflineOutbox('other-user')).resolves.toEqual([]);
  });

  it('distinguishes an empty stored string and a failed read from a missing queue', async () => {
    jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce('').mockRejectedValueOnce(new Error());
    await expect(loadOfflineOutbox('user-offline')).rejects.toBeInstanceOf(OfflineOutboxBlockedError);
    await expect(saveOfflineOutbox('user-offline', [])).rejects.toBeInstanceOf(OfflineOutboxBlockedError);
    expect(AsyncStorage.setItem).not.toHaveBeenCalledWith('uniclife.offline-outbox.v1.user-offline', '[]');
  });

  it('does not skip an invalid operation between a checkout and its dependent return', async () => {
    const nextOperation: OfflineOperation = {
      ...operation,
      id: 'offline-return-12345678',
      type: 'return',
      input: {
        requestId: 'offline-return-12345678',
        expectedVersion: 5,
        loanId: 'local-loan-offline-checkout-12345678',
      },
    };
    const invalidOperation = {
      ...operation,
      id: 'offline-malformed-12345678',
      input: { ...operation.input, borrowerName: '' },
    };
    await AsyncStorage.setItem(
      'uniclife.offline-outbox.v1.user-offline',
      JSON.stringify([operation, invalidOperation, nextOperation]),
    );

    await expect(loadOfflineOutbox('user-offline')).rejects.toBeInstanceOf(OfflineOutboxBlockedError);
    await expect(saveOfflineOutbox('user-offline', [operation, nextOperation])).rejects.toBeInstanceOf(OfflineOutboxBlockedError);
    await expect(AsyncStorage.getItem('uniclife.offline-outbox.v1.user-offline'))
      .resolves.toBe(JSON.stringify([operation, invalidOperation, nextOperation]));
  });

  it('clears both cached data and pending operations for an account', async () => {
    await saveOfflineWorkspaceSnapshot('user-offline', snapshot);
    await saveOfflineServerWorkspaceSnapshot('user-offline', snapshot);
    await saveOfflineOutbox('user-offline', [operation]);

    await clearOfflineWorkspace('user-offline');

    await expect(loadOfflineWorkspaceSnapshot('user-offline')).resolves.toBeNull();
    await expect(loadOfflineServerWorkspaceSnapshot('user-offline')).resolves.toBeNull();
    await expect(loadOfflineOutbox('user-offline')).resolves.toEqual([]);
  });

  it('persists the explicit offline-use mode per account', async () => {
    await saveOfflineMode('user-offline', true);

    await expect(loadOfflineMode('user-offline')).resolves.toBe(true);
    await expect(loadOfflineMode('other-user')).resolves.toBe(false);

    await clearOfflineWorkspace('user-offline');
    await expect(loadOfflineMode('user-offline')).resolves.toBe(false);
  });

  it('preserves a return loan identity while still reading older returns without it', async () => {
    const olderReturn: OfflineOperation = {
      ...operation,
      id: 'offline-return-legacy',
      type: 'return',
      input: { requestId: 'offline-return-legacy', expectedVersion: 4 },
    };
    const guardedReturn: OfflineOperation = {
      ...olderReturn,
      id: 'offline-return-guarded',
      input: {
        ...olderReturn.input,
        requestId: 'offline-return-guarded',
        loanId: 'local-loan-offline-checkout-12345678',
      },
    };

    await saveOfflineOutbox('user-offline', [olderReturn, guardedReturn]);

    await expect(loadOfflineOutbox('user-offline')).resolves.toEqual([olderReturn, guardedReturn]);
  });
});

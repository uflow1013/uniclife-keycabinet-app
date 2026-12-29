import { act, fireEvent, render, within } from '@testing-library/react-native';

import type { OfflineConflict } from '../src/app-state/offline-conflicts';
import SyncConflictsRoute from '../src/app/(details)/sync-conflicts';

const mockActions = {
  listOfflineConflicts: jest.fn(),
  resolveOfflineConflict: jest.fn(),
};
const mockBack = jest.fn();
const mockState = {
  currentUserId: 'member-a', users: [{ id: 'member-b', displayName: 'B' }],
  offlineConflictCount: 1, offlinePendingCount: 1, online: true, offlineMode: false,
  cabinets: [{ id: 'cabinet-1', name: 'Shared', version: 8 }],
  keys: [{ id: 'key-2', cabinetId: 'cabinet-1', name: 'West entrance', note: 'New note' }],
  slots: [
    { id: 'slot-1', cabinetId: 'cabinet-1', position: 1, keyId: null as string | null },
    { id: 'slot-2', cabinetId: 'cabinet-1', position: 2, keyId: null as string | null },
    { id: 'slot-3', cabinetId: 'cabinet-2', position: 3, keyId: null },
  ],
};

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { canGoBack: () => true, back: () => mockBack() },
}));
jest.mock('@/app-state', () => ({ useApp: () => ({ actions: mockActions, state: mockState }) }));
jest.mock('@/i18n', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { count?: number; name?: string; number?: number }) =>
      key + (params?.count ?? params?.name ?? params?.number ?? ''),
    formatDateTime: (value: string, options: Intl.DateTimeFormatOptions) =>
      options.dateStyle ? value.slice(0, 10) : value.slice(11, 16),
  }),
}));
jest.mock('@/components/ui/app-icon', () => ({ AppIcon: () => null }));
jest.mock('@/features/cabinet-prototype/components/key-form-container', () => ({
  KeyFormContainer: jest.requireActual('react-native').View,
}));
jest.mock('@/components/ui/date-time-field', () => {
  const { TextInput } = jest.requireActual('react-native');
  return {
    DateTimeField: ({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) => (
      <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} />
    ),
  };
});

const start = '2026-12-20T09:00:00.000Z';
const overlap: OfflineConflict = {
  cabinetName: 'Shared', keyName: 'Gate', dependentCount: 1, returnedAt: '2026-12-20T14:30:00.000Z',
  server: { operatorId: 'member-b', checkedOutAt: '2026-12-20T14:00:00.000Z', returnedAt: '2026-12-20T15:00:00.000Z' },
  operation: {
    id: 'checkout-a', actorUserId: 'member-a', cabinetId: 'cabinet-1', keyId: 'key-1', createdAt: start,
    baseCabinetVersion: 1, status: 'conflict', conflictCode: 'LOAN_TIME_OVERLAP', type: 'checkout',
    input: { requestId: 'checkout-a', checkedOutAt: start, borrowerName: 'A' },
  },
};
const occupied: OfflineConflict = {
  cabinetName: 'Shared', keyName: 'Backup', dependentCount: 0,
  operation: {
    id: 'add-key-a', actorUserId: 'member-a', cabinetId: 'cabinet-1', createdAt: start,
    baseCabinetVersion: 1, status: 'conflict', conflictCode: 'SLOT_OCCUPIED', type: 'add_key',
    input: { requestId: 'add-key-a', name: 'Backup', slotId: 'slot-1' },
  },
};

const editedKey: OfflineConflict = {
  cabinetName: 'Shared', keyName: 'West entrance', dependentCount: 0,
  operation: {
    id: 'edit-a', actorUserId: 'member-a', cabinetId: 'cabinet-1', keyId: 'key-2', createdAt: start,
    baseCabinetVersion: 1, status: 'conflict', conflictCode: 'EDIT_CONFLICT', type: 'update_key',
    baseFields: { name: 'Entrance', note: 'Old note' }, input: { name: 'Front gate', note: 'Old note' },
  },
};
const renamed: OfflineConflict = {
  cabinetName: 'Shared', dependentCount: 0,
  operation: {
    id: 'rename-a', actorUserId: 'member-a', cabinetId: 'cabinet-1', createdAt: start,
    baseCabinetVersion: 1, status: 'conflict', conflictCode: 'EDIT_CONFLICT', type: 'rename_cabinet',
    baseFields: { name: 'Original' }, input: { name: 'Office' },
  },
};

beforeEach(() => {
  jest.resetAllMocks();
  mockState.online = true;
  mockState.slots[0]!.keyId = null;
  mockState.slots[1]!.keyId = null;
  mockState.offlineConflictCount = 1;
  mockState.offlinePendingCount = 0;
  mockActions.listOfflineConflicts.mockResolvedValue([overlap]);
});

it('shows both loan intervals, avoids a blind retry and allows deferring without changing the queue', async () => {
  const screen = await render(<SyncConflictsRoute />);
  expect(screen.getByText('Gate')).toBeTruthy();
  expect(screen.getByText('conflicts.overlap')).toBeTruthy();
  expect(screen.getAllByText('2026-12-20')).toHaveLength(2);
  expect(screen.getByText('09:00 – 14:30')).toBeTruthy();
  expect(screen.getByText('14:00 – 15:00')).toBeTruthy();
  expect(screen.getByText(/activity.operatorB/)).toBeTruthy();
  expect(screen.queryByText('common.syncRetryConflict')).toBeNull();
  await fireEvent.press(screen.getByText('conflicts.later'));
  expect(mockBack).toHaveBeenCalled();
  expect(mockActions.resolveOfflineConflict).not.toHaveBeenCalled();
});

it('confirms the dependent count, discards one group and keeps the next conflict actionable', async () => {
  mockActions.listOfflineConflicts.mockResolvedValueOnce([overlap, occupied]).mockResolvedValue([occupied]);
  mockActions.resolveOfflineConflict.mockResolvedValue('resolved');
  const screen = await render(<SyncConflictsRoute />);
  await fireEvent.press(screen.getAllByText('conflicts.discard')[0]!);
  expect(screen.getByText('conflicts.discardBody2')).toBeTruthy();
  await fireEvent.press(screen.getByText('common.cancel'));
  expect(mockActions.resolveOfflineConflict).not.toHaveBeenCalled();
  await fireEvent.press(screen.getAllByText('conflicts.discard')[0]!);
  await fireEvent.press(screen.getByText('common.syncDiscard'));
  expect(mockActions.resolveOfflineConflict).toHaveBeenCalledWith('checkout-a', { type: 'discard', expectedDependentCount: 1 });
  expect(screen.getByText('conflicts.discarded')).toBeTruthy();
  expect(screen.queryByText('Gate')).toBeNull();
  expect(screen.getByText('Backup')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'common.syncRetryConflict' })).toBeEnabled();
});

it('validates corrections, keeps confirmation above the keyboard, and only reports success on receipt', async () => {
  let finish!: (result: string) => void;
  mockActions.resolveOfflineConflict.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const screen = await render(<SyncConflictsRoute />);
  await fireEvent.press(screen.getByText('conflicts.edit'));
  const footer = within(screen.getByTestId('key-form-actions'));
  await fireEvent.press(footer.getByText('conflicts.confirm'));
  expect(screen.getByText('conflicts.unchanged')).toBeTruthy();
  const field = screen.getByLabelText('conflicts.returnedAt');
  await fireEvent.changeText(field, '2026-12-20T08:00:00.000Z');
  await fireEvent.press(footer.getByText('conflicts.confirm'));
  expect(screen.getByText('conflicts.invalid')).toBeTruthy();
  const corrected = '2026-12-20T13:45:00.000Z';
  await fireEvent.changeText(field, corrected);
  await fireEvent.press(footer.getByText('conflicts.confirm'));
  expect(screen.getByText('conflicts.reasonHint')).toBeTruthy();
  expect(mockActions.resolveOfflineConflict).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('conflicts.reason'), '  Verified  ');
  await fireEvent.press(footer.getByText('conflicts.confirm'));
  expect(mockActions.resolveOfflineConflict).toHaveBeenCalledWith('checkout-a', {
    type: 'correct', checkedOutAt: start, returnedAt: corrected, reason: 'Verified',
  });
  expect(footer.getByRole('button', { name: 'conflicts.working' })).toBeDisabled();
  await fireEvent.press(footer.getByText('conflicts.working'));
  expect(mockActions.resolveOfflineConflict).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('common.syncSuccess')).toBeNull();
  mockActions.listOfflineConflicts.mockResolvedValue([]);
  await act(async () => finish('resolved'));
  expect(screen.getByText('common.syncSuccess')).toBeTruthy();
  expect(screen.getByText('conflicts.empty')).toBeTruthy();
});

it.each([
  ['pending', 'common.syncPending1'],
  ['conflict', 'conflicts.remains'],
  ['stale', 'conflicts.stale'],
])('reports a %s response without pretending that sync succeeded', async (response, message) => {
  mockActions.listOfflineConflicts.mockResolvedValue([occupied]);
  mockActions.resolveOfflineConflict.mockResolvedValue(response);
  const screen = await render(<SyncConflictsRoute />);
  if (response === 'pending') {
    mockState.offlinePendingCount = 1;
    mockActions.listOfflineConflicts.mockResolvedValue([]);
  }
  await fireEvent.press(screen.getByText('common.syncRetryConflict'));
  expect(mockActions.resolveOfflineConflict).toHaveBeenCalledWith('add-key-a', { type: 'retry' });
  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.queryByText('common.syncSuccess')).toBeNull();
  if (response !== 'pending') expect(screen.getByText('Backup')).toBeTruthy();
});

it('can retry reading the queue and retains the conflict after a failed write', async () => {
  mockActions.listOfflineConflicts.mockRejectedValueOnce(new Error('read failed'));
  mockActions.resolveOfflineConflict.mockRejectedValueOnce(new Error('write failed'));
  const screen = await render(<SyncConflictsRoute />);
  await fireEvent.press(screen.getByText('common.retry'));
  await fireEvent.press(screen.getByText('conflicts.discard'));
  await fireEvent.press(screen.getByText('common.syncDiscard'));
  expect(screen.getByText('conflicts.failed')).toBeTruthy();
  expect(screen.getByText('Gate')).toBeTruthy();
  expect(screen.queryByText('conflicts.discarded')).toBeNull();
});

it('can defer a decision while offline without offering a nonfunctional network action', async () => {
  mockState.online = false;
  const screen = await render(<SyncConflictsRoute />);
  expect(screen.getByText('conflicts.offline')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'conflicts.edit' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'conflicts.discard' })).toBeEnabled();
});

it('can return immediately when a cloud loan may have closed and rechecking it takes time', async () => {
  mockActions.listOfflineConflicts.mockResolvedValue([{ ...overlap, server: { ...overlap.server, returnedAt: undefined } }]);
  let finish!: (result: string) => void;
  mockActions.resolveOfflineConflict.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const screen = await render(<SyncConflictsRoute />);
  await fireEvent.press(screen.getByText('common.syncRetryConflict'));
  expect(mockActions.resolveOfflineConflict).toHaveBeenCalledWith('checkout-a', { type: 'retry' });
  expect(screen.getByText('conflicts.working')).toBeTruthy();
  await fireEvent.press(screen.getByText('conflicts.later'));
  expect(mockBack).toHaveBeenCalledTimes(1);
  await screen.unmount();
  await act(async () => finish('resolved'));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it('updates pending feedback if the server still finds a conflict after a delayed retry', async () => {
  mockActions.listOfflineConflicts.mockResolvedValue([occupied]);
  mockActions.resolveOfflineConflict.mockResolvedValue('pending');
  const screen = await render(<SyncConflictsRoute />);
  mockActions.listOfflineConflicts.mockResolvedValue([]);
  mockState.offlinePendingCount = 1;
  mockState.offlineConflictCount = 0;
  await fireEvent.press(screen.getByText('common.syncRetryConflict'));
  expect(screen.getByText('common.syncPending1')).toBeTruthy();
  mockState.offlineConflictCount = 1;
  mockState.offlinePendingCount = 0;
  mockActions.listOfflineConflicts.mockResolvedValue([occupied]);
  await screen.rerender(<SyncConflictsRoute />);
  expect(screen.getByText('conflicts.remains')).toBeTruthy();
  expect(screen.queryByText('common.syncPending1')).toBeNull();
  expect(screen.queryByText('common.syncSuccess')).toBeNull();
});

it('gives each date its own row when the loan crosses midnight', async () => {
  mockActions.listOfflineConflicts.mockResolvedValue([{ ...overlap, returnedAt: '2026-12-21T10:00:00.000Z' }]);
  const screen = await render(<SyncConflictsRoute />);
  expect(screen.getByText('2026-12-21')).toBeTruthy();
  expect(screen.getByText('activity.checkOut · 09:00')).toBeTruthy();
  expect(screen.getByText('activity.return · 10:00')).toBeTruthy();
  expect(screen.getByText('14:00 – 15:00')).toBeTruthy();
});

it('clears pending feedback when a slow sync completes', async () => {
  mockActions.listOfflineConflicts.mockResolvedValue([occupied]);
  mockActions.resolveOfflineConflict.mockResolvedValue('pending');
  const screen = await render(<SyncConflictsRoute />);
  mockActions.listOfflineConflicts.mockResolvedValue([]);
  mockState.offlinePendingCount = 1;
  mockState.offlineConflictCount = 0;
  await fireEvent.press(screen.getByText('common.syncRetryConflict'));
  expect(screen.getByText('common.syncPending1')).toBeTruthy();
  mockState.offlinePendingCount = 0;
  await screen.rerender(<SyncConflictsRoute />);
  expect(screen.queryByText('common.syncPending1')).toBeNull();
  expect(screen.getByText('common.syncSuccess')).toBeTruthy();
});

it('offers only free slots in this cabinet and confirms the new slot once', async () => {
  mockState.slots[0]!.keyId = 'key-2';
  mockActions.listOfflineConflicts.mockResolvedValue([occupied]);
  mockActions.resolveOfflineConflict.mockResolvedValue('resolved');
  const screen = await render(<SyncConflictsRoute />);
  expect(screen.getByText('conflicts.cloud · key.slotNumber1')).toBeTruthy();
  expect(screen.getByText('West entrance')).toBeTruthy();
  expect(screen.queryByText('common.syncRetryConflict')).toBeNull();
  expect(screen.queryByText('key.slotNumber2')).toBeNull();
  await fireEvent.press(screen.getByText('conflicts.chooseSlot'));
  expect(screen.queryByText('key.slotNumber1')).toBeNull();
  expect(screen.queryByText('key.slotNumber3')).toBeNull();
  await fireEvent.press(screen.getByText('key.slotNumber2'));
  expect(screen.getByText('key.addToSlot2')).toBeTruthy();
  expect(screen.getByText('Shared · Backup')).toBeTruthy();
  expect(mockActions.resolveOfflineConflict).not.toHaveBeenCalled();
  mockActions.listOfflineConflicts.mockResolvedValue([]);
  await fireEvent.press(screen.getByText('key.addAction'));
  expect(mockActions.resolveOfflineConflict).toHaveBeenCalledTimes(1);
  expect(mockActions.resolveOfflineConflict).toHaveBeenCalledWith('add-key-a', { type: 'move', slotId: 'slot-2' });
  expect(screen.getByText('common.syncSuccess')).toBeTruthy();
});

it('confirms only the selected change when another conflict remains', async () => {
  mockActions.listOfflineConflicts.mockResolvedValueOnce([occupied, overlap]).mockResolvedValue([overlap]);
  mockActions.resolveOfflineConflict.mockResolvedValue('resolved');
  const screen = await render(<SyncConflictsRoute />);
  await fireEvent.press(screen.getByText('common.syncRetryConflict'));
  expect(screen.getByText('conflicts.synced')).toBeTruthy();
  expect(screen.queryByText('common.syncSuccess')).toBeNull();
  expect(screen.getByText('Gate')).toBeTruthy();
});

it('does not offer a move when the cabinet is full or a network action while offline', async () => {
  mockState.slots[0]!.keyId = 'key-2';
  mockState.slots[1]!.keyId = 'key-3';
  mockActions.listOfflineConflicts.mockResolvedValue([occupied, editedKey]);
  const screen = await render(<SyncConflictsRoute />);
  expect(screen.getByText('conflicts.noSlot')).toBeTruthy();
  expect(screen.queryByText('conflicts.chooseSlot')).toBeNull();
  mockState.slots[1]!.keyId = null;
  mockState.online = false;
  await screen.rerender(<SyncConflictsRoute />);
  expect(screen.queryByText('conflicts.chooseSlot')).toBeNull();
  expect(screen.queryByText('conflicts.keep')).toBeNull();
  expect(screen.queryByText('common.syncRetryConflict')).toBeNull();
  expect(screen.getAllByText('conflicts.discard')).toHaveLength(2);
});

it.each([
  [editedKey, 'key.nameLabel · Front gate', 'key.nameLabel · West entrance'],
  [renamed, 'cabinet.cabinetNameLabel · Office', 'cabinet.cabinetNameLabel · Shared'],
] as const)('confirms only the local edits against the displayed version for %s', async (item, local, cloud) => {
  mockActions.listOfflineConflicts.mockResolvedValue([item]);
  mockActions.resolveOfflineConflict.mockResolvedValue('conflict');
  const screen = await render(<SyncConflictsRoute />);
  expect(screen.getByText(local)).toBeTruthy();
  expect(screen.getByText(cloud)).toBeTruthy();
  if (item === editedKey) {
    expect(screen.getByText('key.noteLabel · New note')).toBeTruthy();
    expect(screen.queryByText(/Old note/)).toBeNull();
  }
  expect(screen.queryByText('common.syncRetryConflict')).toBeNull();
  await fireEvent.press(screen.getByText('conflicts.keep'));
  expect(screen.getByText('conflicts.keepBody')).toBeTruthy();
  await fireEvent.press(screen.getByText('common.cancel'));
  expect(mockActions.resolveOfflineConflict).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('conflicts.keep'));
  await fireEvent.press(screen.getByText('common.confirm'));
  expect(mockActions.resolveOfflineConflict).toHaveBeenCalledWith(item.operation.id, { type: 'keep', expectedVersion: 8 });
  expect(screen.getByText('conflicts.remains')).toBeTruthy();
  expect(screen.getByText('conflicts.changed')).toBeTruthy();
  expect(screen.queryByText('common.syncSuccess')).toBeNull();
});

it('shows the total waiting count only once while other changes remain in the queue', async () => {
  mockActions.listOfflineConflicts.mockResolvedValue([occupied]);
  mockActions.resolveOfflineConflict.mockResolvedValue('pending');
  const screen = await render(<SyncConflictsRoute />);
  mockActions.listOfflineConflicts.mockResolvedValue([]);
  mockState.offlinePendingCount = 3;
  mockState.offlineConflictCount = 0;
  await fireEvent.press(screen.getByText('common.syncRetryConflict'));
  expect(screen.getAllByText('common.syncPending3')).toHaveLength(1);
  mockState.offlinePendingCount = 2;
  await screen.rerender(<SyncConflictsRoute />);
  expect(screen.getByText('common.syncPending2')).toBeTruthy();
  expect(screen.queryByText('common.syncPending3')).toBeNull();
  expect(screen.queryByText('common.syncSuccess')).toBeNull();
});

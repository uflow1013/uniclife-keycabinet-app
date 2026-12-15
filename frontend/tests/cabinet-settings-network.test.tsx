import { fireEvent, render } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { ApiError } from '../src/api/client';
import { CabinetSettings } from '../src/features/cabinet-prototype/components/cabinet-sections';
import type { CabinetView, MemberView, PrototypeApp } from '../src/features/cabinet-prototype/types';

jest.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/api/config', () => ({ apiConfig: { baseUrl: 'https://example.com/api/v1' } }));
jest.mock('@/components/ui/app-icon', () => ({ AppIcon: () => null }));
jest.mock('@/components/ui/bottom-sheet', () => ({ BottomSheet: () => null }));
jest.mock('@/components/ui/product-image', () => ({ ProductImage: () => null }));

const cabinet: CabinetView = {
  id: 'cabinet-a',
  name: 'Storage',
  location: 'Test office',
  timezone: 'UTC',
  status: 'online',
  lastSyncedAt: '2026-12-15T00:00:00.000Z',
  skuId: 'test-sku',
  skuCode: 'TEST',
  model: 'Test cabinet',
  color: 'Black',
  capacity: 24,
  role: 'superAdmin',
  availableCount: 1,
  checkedOutCount: 0,
  overdueCount: 0,
};
const owner: MemberView = {
  id: 'owner-membership',
  cabinetId: cabinet.id,
  userId: 'owner',
  name: 'Cabinet owner',
  email: 'owner@example.test',
  role: 'superAdmin',
  boundAt: cabinet.lastSyncedAt,
};
const member: MemberView = {
  ...owner,
  id: 'admin-membership',
  userId: 'admin',
  name: 'Cached admin',
  email: 'admin@example.test',
  role: 'admin',
};

const actions = {
  addKey: jest.fn(),
  updateKey: jest.fn(),
  deleteKey: jest.fn(),
  renameCabinet: jest.fn(),
  checkoutKey: jest.fn(),
  returnKey: jest.fn(),
  removeMember: jest.fn(),
  transferSuperAdmin: jest.fn(),
  deleteAllKeys: jest.fn(),
  disconnectCabinet: jest.fn(),
  deleteCabinet: jest.fn(),
  createJoinInvitation: jest.fn(),
  revokeJoinInvitation: jest.fn(),
};

function settings(overrides: Partial<PrototypeApp> = {}) {
  const app: PrototypeApp = {
    ...actions,
    cabinets: [cabinet],
    members: [owner],
    slots: [],
    keys: [{
      id: 'key-a',
      cabinetId: cabinet.id,
      slotId: 'slot-a',
      slotNumber: 1,
      name: 'Drawer key',
      note: '',
      status: 'available',
    }],
    loans: [],
    events: [],
    currentUserId: owner.userId,
    now: cabinet.lastSyncedAt,
    isOffline: false,
    offlineMode: false,
    offlineSyncStatus: 'idle',
    offlinePendingCount: 0,
    offlineConflictCount: 0,
    offlineKeyWorkCabinetIds: [],
    offlineWritableCabinetIds: [],
    isLoading: false,
    sessionExpired: false,
    ...overrides,
  };
  return <CabinetSettings app={app} cabinet={cabinet} onRefresh={jest.fn()} refreshing={false} />;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

it('explains disabled settings and keeps cached values and sole-admin rename available in manual offline mode', async () => {
  const screen = await render(settings({ offlineMode: true, offlineWritableCabinetIds: [cabinet.id] }));

  expect(screen.getByDisplayValue(cabinet.name)).toBeTruthy();
  expect(screen.getByText(owner.name)).toBeTruthy();
  expect(screen.getAllByText('cabinet.offlineDescription')).toHaveLength(3);
  for (const name of ['cabinetInvite.generate', 'cabinet.clearKeysAction', 'cabinetManagement.deleteConfirm']) {
    await fireEvent.press(screen.getByRole('button', { name, disabled: true }));
  }
  expect(actions.createJoinInvitation).not.toHaveBeenCalled();
  expect(actions.deleteAllKeys).not.toHaveBeenCalled();
  expect(actions.deleteCabinet).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByDisplayValue(cabinet.name), 'Renamed storage');
  await fireEvent.press(screen.getByRole('button', { name: 'cabinet.renameAction', disabled: false }));
  expect(actions.renameCabinet).toHaveBeenCalledWith({ cabinetId: cabinet.id, name: 'Renamed storage' });
});

it('blocks shared rename and member management even if key operations remain available offline', async () => {
  const screen = await render(settings({
    isOffline: true,
    members: [owner, member],
    offlineKeyWorkCabinetIds: [cabinet.id],
  }));

  expect(screen.getByText(member.name)).toBeTruthy();
  expect(screen.getAllByText('cabinet.offlineDescription')).toHaveLength(5);
  expect(screen.queryByText('common.offlineSharedReadOnly')).toBeNull();
  await fireEvent.changeText(screen.getByDisplayValue(cabinet.name), 'Renamed storage');
  await fireEvent.press(screen.getByRole('button', { name: 'cabinet.renameAction', disabled: true }));
  await fireEvent.press(screen.getByRole('button', { name: 'cabinet.memberActions', disabled: true }));
  expect(actions.renameCabinet).not.toHaveBeenCalled();
  expect(screen.queryByText('cabinet.removeMember')).toBeNull();
});

it('stops an online-only member change if the connection drops while confirmation is open', async () => {
  const screen = await render(settings({ members: [owner, member] }));
  await fireEvent.press(screen.getByRole('button', { name: 'cabinet.memberActions' }));
  await fireEvent.press(screen.getByRole('button', { name: 'cabinet.removeMember' }));
  await screen.rerender(settings({ isOffline: true, members: [owner, member] }));
  await fireEvent.press(screen.getByRole('button', { name: 'cabinet.removeMemberConfirm' }));

  expect(actions.removeMember).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith('cabinet.actionFailedTitle', 'cabinet.offlineDescription');
});

it.each([
  ['REQUEST_TIMEOUT', 0, 'cabinet.offlineDescription'],
  ['FORBIDDEN', 403, 'cabinetInvite.failed'],
])('gives the appropriate reason when the invitation request fails with %s', async (code, status, message) => {
  actions.createJoinInvitation.mockRejectedValueOnce(new ApiError(status, code, 'test failure'));
  const screen = await render(settings());
  await fireEvent.press(screen.getByRole('button', { name: 'cabinetInvite.generate' }));

  expect(Alert.alert).toHaveBeenCalledWith('cabinet.actionFailedTitle', message);
});

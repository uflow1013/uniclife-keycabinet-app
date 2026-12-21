import { fireEvent, render } from '@testing-library/react-native';

import { OfflineModeBadge, OfflineSyncBanner } from '../src/features/app-refresh/offline-sync-banner';

const mockActions = { discardOfflineConflicts: jest.fn(), refreshIfStale: jest.fn(), setOfflineMode: jest.fn() };
const mockSelectors = {
  cabinetsForCurrentUser: jest.fn(),
  membersForCabinet: (id: string) => id === 'private-cabinet' ? ['admin'] : ['admin', 'operator'],
};
const initialState = {
  online: true,
  offlineMode: false,
  offlinePendingCount: 0,
  offlineConflictCount: 0,
  offlineSyncStatus: 'idle',
  workspaceRefreshing: false,
};
let mockState = initialState;

jest.mock('@/app-state', () => ({ useApp: () => ({ actions: mockActions, selectors: mockSelectors, state: mockState }) }));
jest.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/ui/app-icon', () => ({ AppIcon: () => null }));

beforeEach(() => {
  mockState = initialState;
  jest.clearAllMocks();
  mockSelectors.cabinetsForCurrentUser.mockReturnValue([{ id: 'private-cabinet' }]);
  mockActions.setOfflineMode.mockReset().mockResolvedValue(undefined);
});

it.each([true, false])('shows the queue protection warning even in offline mode (%s) without a discard action', async (offlineMode) => {
  mockState = { ...initialState, offlineMode, offlineConflictCount: 1, offlineSyncStatus: 'blocked' };
  const screen = await render(<OfflineSyncBanner />);

  expect(screen.getByText('common.offlineOutboxBlocked')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it('keeps normal replay as a status and removes it after success', async () => {
  mockState = { ...initialState, offlineSyncStatus: 'syncing', offlinePendingCount: 1 };
  const screen = await render(<OfflineSyncBanner />);

  expect(screen.getByText('common.syncing')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();

  mockState = { ...initialState, offlineSyncStatus: 'success' };
  await screen.rerender(<OfflineSyncBanner />);
  expect(screen.queryByText('common.syncing')).toBeNull();
  expect(screen.queryByText('common.syncSuccess')).toBeNull();
});

it('lets the Home header show progress while cached workspace validation is in flight', async () => {
  mockState = { ...initialState, workspaceRefreshing: true, online: false, offlinePendingCount: 1 };
  const screen = await render(<OfflineSyncBanner />);

  expect(screen.queryByText('common.syncPending')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();

  mockState = { ...mockState, workspaceRefreshing: false };
  await screen.rerender(<OfflineSyncBanner />);
  expect(screen.getByText('common.syncPending')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'common.syncRetry' })).toBeTruthy();
});

it('keeps unresolved changes reviewable on return online and confirms discard', async () => {
  mockState = { ...initialState, offlineConflictCount: 1, offlineSyncStatus: 'conflict' };
  const screen = await render(<OfflineSyncBanner />);
  const review = screen.getByRole('button', { name: 'common.syncConflict, common.syncResolve' });

  expect(screen.queryByText('common.syncConflictCount')).toBeNull();
  await fireEvent.press(review);
  expect(screen.getByText('common.syncConflictCount')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'common.syncRetryConflict', disabled: false })).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'common.syncUseServer' }));
  expect(mockActions.discardOfflineConflicts).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'common.syncDiscard' }));
  expect(mockActions.discardOfflineConflicts).toHaveBeenCalledTimes(1);
});

it('offers a single Home badge in explicit offline mode and syncs on press', async () => {
  mockState = { ...initialState, offlineMode: true, online: false, offlineConflictCount: 1, offlinePendingCount: 2 };
  const content = <><OfflineModeBadge /><OfflineSyncBanner /></>;
  const screen = await render(content);
  const badge = screen.getByRole('button', { name: 'common.offlineUseActive, common.offlineUseSwitch' });

  expect(screen.getAllByRole('button')).toHaveLength(1);
  await fireEvent.press(badge);
  expect(mockActions.setOfflineMode).toHaveBeenCalledTimes(1);
  expect(mockActions.setOfflineMode).toHaveBeenCalledWith({ enabled: false });
  expect(screen.getAllByRole('button')).toHaveLength(1);
});

it('keeps the badge and gives one actionable message if synchronization cannot start', async () => {
  mockState = { ...initialState, offlineMode: true, online: false };
  mockActions.setOfflineMode.mockRejectedValueOnce(new Error('no network'));
  const screen = await render(<OfflineModeBadge />);
  const name = 'common.offlineUseActive, common.offlineUseSwitch';

  await fireEvent.press(screen.getByRole('button', { name }));
  expect(screen.getAllByText('common.offlineNetworkUnavailable')).toHaveLength(1);
  await fireEvent.press(screen.getByRole('button', { name: 'common.done' }));
  expect(screen.getByRole('button', { name })).toBeTruthy();
});

it('still offers reconnect and entry to explicit offline mode after an involuntary disconnect', async () => {
  mockState = { ...initialState, online: false };
  const screen = await render(<OfflineSyncBanner />);

  await fireEvent.press(screen.getByRole('button', { name: 'common.syncRetry' }));
  expect(mockActions.refreshIfStale).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'common.offlineUseAction' }));
  expect(screen.getByText('common.offlineUseSingleAdminDescription')).toBeTruthy();
  expect(mockActions.setOfflineMode).not.toHaveBeenCalled();
  const [, confirmOffline] = screen.getAllByRole('button', { name: 'common.offlineUseAction' });
  await fireEvent.press(confirmOffline);
  expect(mockActions.setOfflineMode).toHaveBeenCalledWith({ enabled: true });
});

it('explains that shared cabinets are read-only for an account that also has solo cabinets', async () => {
  mockState = { ...initialState, online: false };
  mockSelectors.cabinetsForCurrentUser.mockReturnValue([{ id: 'private-cabinet' }, { id: 'shared-cabinet' }]);
  const screen = await render(<OfflineSyncBanner />);

  await fireEvent.press(screen.getByRole('button', { name: 'common.offlineUseAction' }));

  expect(screen.getByText(/common.offlineUseSingleAdminDescription/)).toBeTruthy();
  expect(screen.getByText(/common.offlineSharedReadOnly/)).toBeTruthy();
});

import { act, render } from '@testing-library/react-native';

import HomeRoute from '../src/app/(tabs)/index';

const mockRefresh = jest.fn<Promise<void>, []>();
const mockRefreshIfStale = jest.fn<Promise<void>, unknown[]>();
const mockActions = { refresh: mockRefresh, refreshIfStale: mockRefreshIfStale };
const mockRefreshControl = jest.fn<void, [{ onRefresh?: () => void; refreshing: boolean }]>();
const mockSelectors = {
  cabinetsForCurrentUser: () => [{ id: 'cabinet-1', name: 'Cached Test Cabinet', skuId: 'sku-1' }],
  borrowedKeys: () => [],
  skuById: () => undefined,
  cabinetMetrics: () => ({ capacity: 60, overdue: 0 }),
};
const initialState = {
  online: true,
  offlineMode: false,
  workspaceRefreshing: false,
  offlineSnapshotAt: '2026-12-14T00:00:00.000Z',
  offlinePendingCount: 0,
  offlineConflictCount: 0,
  offlineSyncStatus: 'idle',
  loans: [],
};
let mockState = { ...initialState };

jest.mock('@/app-state', () => ({
  useApp: () => ({ actions: mockActions, selectors: mockSelectors, state: mockState }),
}));
jest.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('expo-router', () => ({
  router: {},
  useLocalSearchParams: () => ({}),
  useFocusEffect: (callback: () => void) => jest.requireActual('react').useEffect(callback, [callback]),
}));
jest.mock('heroui-native/dialog', () => ({ Dialog: () => null }));
jest.mock('heroui-native/toast', () => ({ useToast: () => ({ toast: { show: jest.fn() } }) }));
jest.mock('@/styles/theme', () => ({
  useAppTheme: () => ({ palette: { brand: '#2760ff', muted: '#757575', surface: '#ffffff' } }),
}));
jest.mock('@/components/ui/app-icon', () => ({ AppIcon: () => null }));
jest.mock('@/components/ui/app-refresh-control', () => ({
  useAppRefreshControl: (options: { onRefresh?: () => void; refreshing: boolean }) => mockRefreshControl(options),
}));
jest.mock('@/components/ui/product-image', () => ({ ProductImage: () => null }));
jest.mock('@/features/account/components/account-ui', () => ({ UserAvatar: () => null }));
jest.mock('@/features/auth/use-auth-actions', () => ({ authErrorKey: () => 'errors.network' }));
jest.mock('@/features/home/components/home-spotlight-guide', () => ({ HomeSpotlightGuide: () => null }));
jest.mock('@/features/notifications/notifications-provider', () => ({ useNotifications: () => ({ unreadCount: 0 }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockState = { ...initialState };
  mockRefresh.mockResolvedValue();
  mockRefreshIfStale.mockResolvedValue();
});

it('keeps cached cabinets visible through initial validation and only shows the cached row when it settles offline', async () => {
  mockState.workspaceRefreshing = true;
  const screen = await render(<HomeRoute />);

  expect(screen.getByText('Cached Test Cabinet')).toBeTruthy();
  expect(screen.getByTestId('home-refresh-progress')).toBeTruthy();
  expect(screen.queryByText('common.cachedData')).toBeNull();
  expect(mockRefreshControl).toHaveBeenLastCalledWith({ onRefresh: undefined, refreshing: false });

  mockState = { ...mockState, online: false, workspaceRefreshing: false };
  await screen.rerender(<HomeRoute />);

  expect(screen.getByText('Cached Test Cabinet')).toBeTruthy();
  expect(screen.getByText('common.cachedData')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'common.syncRetry' })).toBeTruthy();
  expect(screen.queryByTestId('home-refresh-progress')).toBeNull();
  expect(mockRefreshControl).toHaveBeenLastCalledWith({ onRefresh: undefined, refreshing: false });
});

it('uses header progress for an online pull and shows only the cached notice if the connection drops', async () => {
  let finishRefresh!: () => void;
  mockRefresh.mockReturnValueOnce(new Promise<void>((resolve) => { finishRefresh = resolve; }));
  const screen = await render(<HomeRoute />);
  const { onRefresh } = mockRefreshControl.mock.lastCall![0];

  expect(screen.queryByTestId('home-refresh-progress')).toBeNull();
  expect(onRefresh).toEqual(expect.any(Function));
  await act(async () => { onRefresh?.(); });

  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(mockRefreshControl).toHaveBeenLastCalledWith({ onRefresh: expect.any(Function), refreshing: false });
  expect(screen.getByTestId('home-refresh-progress')).toBeTruthy();
  expect(screen.queryByText('common.cachedData')).toBeNull();

  mockState = { ...mockState, online: false };
  await screen.rerender(<HomeRoute />);
  await act(async () => { finishRefresh(); });

  expect(screen.getByText('Cached Test Cabinet')).toBeTruthy();
  expect(screen.getByText('common.cachedData')).toBeTruthy();
  expect(screen.queryByTestId('home-refresh-progress')).toBeNull();
  expect(mockRefreshControl).toHaveBeenLastCalledWith({ onRefresh: undefined, refreshing: false });
});

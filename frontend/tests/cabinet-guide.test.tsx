import { fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';

import CabinetDetailRoute from '../src/app/(details)/cabinets/[cabinetId]/index';
import { GUIDE_PREVIEW_CABINET_ID } from '../src/features/home/home-guide';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn(), dismissTo: jest.fn(), setParams: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/api/config', () => ({ apiConfig: {} }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 30, bottom: 20, left: 0, right: 0 }),
}));
jest.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key, formatNumber: String }),
}));
jest.mock('@/components/ui/app-icon', () => ({ AppIcon: () => null }));
jest.mock('@/components/ui/bottom-sheet', () => ({ BottomSheet: () => null }));
jest.mock('@/components/ui/product-image', () => ({ ProductImage: () => null }));
jest.mock('@/components/ui/swipe-segment-pager', () => ({ SwipeSegmentPager: () => null }));
jest.mock('@/features/app-refresh/use-app-refresh', () => ({ useAppRefresh: () => ({ refreshing: false }) }));
jest.mock('@/features/cabinet-prototype/use-prototype-app', () => ({ usePrototypeApp: () => mockApp }));
jest.mock('@/features/home/use-spotlight-target', () => ({
  useSpotlightTarget(onMeasure?: (rect: object) => void) {
    const React = jest.requireActual('react');
    const rect = React.useMemo(() => ({ x: 20, y: 180, width: 240, height: 50 }), []);
    React.useLayoutEffect(() => { onMeasure?.(rect); });
    return onMeasure ? { measure: jest.fn() } : undefined;
  },
}));

const cabinet = { id: 'cabinet-a', name: 'Storage', role: 'admin' };
const slot = { id: 'slot-a', cabinetId: cabinet.id, number: 1, status: 'empty' };
const mockParams = { cabinetId: cabinet.id, guide: 'register-key' };
const mockApp = {
  cabinets: [cabinet],
  slots: [slot],
  keys: [],
  members: [],
  createJoinInvitation: jest.fn(),
};

beforeEach(() => {
  jest.clearAllMocks();
  mockApp.cabinets = [cabinet];
  mockApp.slots = [slot];
  mockParams.cabinetId = cabinet.id;
  mockParams.guide = 'register-key';
});

it('advances from registration to the Settings invitation button and can return to the same slot', async () => {
  const screen = await render(<CabinetDetailRoute />);
  expect(screen.getByTestId('cabinet-guide-register-slot')).toBeTruthy();
  await fireEvent.press(screen.getByText('home.guideNext'));
  expect(screen.getByRole('tab', { name: 'cabinet.segment.settings', selected: true })).toBeTruthy();
  expect(screen.getByTestId('cabinet-invite-button')).toBeTruthy();
  expect(screen.getByText('home.guide.steps.3.description')).toBeTruthy();
  await fireEvent.press(screen.getByText('home.guideBack'));
  expect(screen.getByTestId('cabinet-guide-register-slot')).toBeTruthy();
  await fireEvent.press(screen.getByText('home.guideNext'));
  await fireEvent.press(screen.getByText('home.guideDone'));
  expect(screen.queryByTestId('home-spotlight-guide')).toBeNull();
  expect(screen.getByRole('tab', { name: 'cabinet.segment.settings', selected: true })).toBeTruthy();
  expect(mockApp.createJoinInvitation).not.toHaveBeenCalled();
  expect(router.back).not.toHaveBeenCalled();
});

it.each([true, false])('shows the invitation after Add cabinet and can return to it (preview: %s)', async (preview) => {
  mockApp.slots = [];
  mockParams.guide = 'invite-admin';
  if (preview) {
    mockApp.cabinets = [];
    mockParams.cabinetId = GUIDE_PREVIEW_CABINET_ID;
  }
  const screen = await render(<CabinetDetailRoute />);
  expect(screen.getByText(preview ? 'home.guideDemoCabinet' : cabinet.name)).toBeTruthy();
  expect(screen.getByTestId('home-spotlight-target-3')).toBeTruthy();
  expect(screen.getByText('cabinetInvite.generate')).toBeTruthy();
  expect(screen.queryByText('cabinet.notFoundTitle')).toBeNull();
  await fireEvent.press(screen.getByText('home.guideBack'));
  expect(router.dismissTo).toHaveBeenCalledWith({ pathname: '/(tabs)', params: { guideStep: 'add-cabinet' } });
  expect(mockApp.createJoinInvitation).not.toHaveBeenCalled();
});

it.each(['home.guideDone', 'home.guideSkip'])('leaves the read-only preview on %s', async (action) => {
  mockApp.cabinets = [];
  mockApp.slots = [];
  mockParams.guide = 'invite-admin';
  mockParams.cabinetId = GUIDE_PREVIEW_CABINET_ID;
  const screen = await render(<CabinetDetailRoute />);
  expect(screen.queryByText('cabinet.renameTitle')).toBeNull();
  await fireEvent.press(screen.getByText(action));
  expect(router.back).toHaveBeenCalledTimes(1);
  expect(mockApp.createJoinInvitation).not.toHaveBeenCalled();
});

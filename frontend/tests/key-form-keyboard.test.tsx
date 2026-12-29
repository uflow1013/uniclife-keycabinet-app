import { act, fireEvent, render, within } from '@testing-library/react-native';
import { DeviceEventEmitter, Keyboard, Platform, StyleSheet } from 'react-native';

import AddKeyRoute from '../src/app/(details)/cabinets/[cabinetId]/keys/new';
import CheckOutKeyRoute from '../src/app/(details)/cabinets/[cabinetId]/loans/[keyId]';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn() },
  useLocalSearchParams: () => ({ cabinetId: 'cabinet', keyId: 'key', slotId: 'slot' }),
}));
jest.mock('@/api/config', () => ({ apiConfig: {} }));
jest.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@react-native-community/datetimepicker', () => {
  const { View } = jest.requireActual('react-native');
  return (props: { mode: string }) =>
    jest.requireActual('react').createElement(View, { testID: `picker-${props.mode}`, ...props });
});
jest.mock('heroui-native/dialog', () => {
  const { View, Text } = jest.requireActual('react-native');
  return {
    Dialog: Object.assign(({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) => isOpen ? children : null, {
      Portal: View, Content: View, Overlay: View, Title: Text,
    }),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 60, bottom: 30, left: 0, right: 0 }),
}));
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: jest.requireActual('react-native').View },
  KeyboardState: { OPENING: 1 },
  useAnimatedKeyboard: () => ({ height: mockKeyboardHeight, state: mockKeyboardState }),
  useSharedValue: (value: number) => jest.requireActual('react').useRef({ value }).current,
  useAnimatedStyle: (getStyle: () => object) => getStyle(),
}));
// Jest resolves .ios.tsx once, even when a test changes Platform.OS.
jest.mock('@/features/cabinet-prototype/components/key-form-container', () => ({
  KeyFormContainer: (props: React.PropsWithChildren) => {
    const { Platform } = jest.requireActual('react-native');
    const { KeyFormContainer } = Platform.OS === 'ios'
      ? jest.requireActual('@/features/cabinet-prototype/components/key-form-container.ios')
      : jest.requireActual('@/features/cabinet-prototype/components/key-form-container.tsx');
    return jest.requireActual('react').createElement(KeyFormContainer, props);
  },
}));
jest.mock('@/features/cabinet-prototype/components/event-list', () => ({ PrototypeEventList: () => null }));
jest.mock('@/features/cabinet-prototype/use-prototype-app', () => ({
  usePrototypeApp: () => mockApp,
}));

const mockApp = {
  currentUserId: 'member',
  cabinets: [{ id: 'cabinet', name: 'Cabinet' }],
  slots: [{ id: 'slot', cabinetId: 'cabinet', number: 2 }],
  keys: [{ id: 'key', cabinetId: 'cabinet', name: 'Key', status: 'available', note: '' }],
  events: [],
  isOffline: false,
  offlineKeyWorkCabinetIds: [],
};
const mockKeyboardHeight = { value: 0 };
const mockKeyboardState = { value: 2 };
const originalOS = Platform.OS;

afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  mockApp.isOffline = false;
  mockKeyboardHeight.value = 0;
  mockKeyboardState.value = 2;
  jest.restoreAllMocks();
});

const forms = [
  { Route: AddKeyRoute, name: 'key.nameLabel', detail: 'key.noteLabel', submit: 'key.addAction' },
  { Route: CheckOutKeyRoute, name: 'loan.borrowerName', detail: 'loan.borrowerContactOptional', submit: 'loan.confirmCheckout' },
];

describe.each(forms)('$submit', ({ Route, name, detail, submit }) => {
  it.each(['ios', 'android'])('keeps one fixed action on %s across keyboard changes and field switches', async (platform) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const screen = await render(<Route />);
    const form = screen.getByTestId('key-form');
    const actions = screen.getByTestId('key-form-actions');
    expect(actions.parent).toBe(form);
    await fireEvent(form, 'layout', {
      persist: () => undefined,
      nativeEvent: { layout: { x: 0, y: 60, width: 390, height: 760 } },
    });

    const changeKeyboard = async (height: number) => {
      if (platform === 'ios') {
        mockKeyboardHeight.value = height;
        await screen.rerender(<Route />);
      } else {
        await act(async () => {
          DeviceEventEmitter.emit(height ? 'keyboardDidShow' : 'keyboardDidHide', {
            duration: 0,
            endCoordinates: { screenX: 0, screenY: 850 - height, width: 390, height },
          });
        });
      }
      // The outer safe area already accounts for the bottom 30 points.
      expect(StyleSheet.flatten(form.props.style).paddingBottom).toBe(Math.max(0, height - 30));
      expect(screen.getByText(submit)).toBe(within(actions).getByText(submit));
    };

    if (platform === 'ios') {
      await changeKeyboard(15);
      await changeKeyboard(155);
    }
    await changeKeyboard(320);
    await fireEvent.changeText(screen.getByLabelText(name), 'First');
    await changeKeyboard(370);
    await fireEvent.changeText(screen.getByLabelText(detail), 'Second');
    await changeKeyboard(0);
    await changeKeyboard(320);
    expect(screen.getByDisplayValue('First')).toBeTruthy();
    expect(screen.getByDisplayValue('Second')).toBeTruthy();
    await changeKeyboard(0);
  });

  it('keeps the offline read-only warning and disables submission', async () => {
    mockApp.isOffline = true;
    const screen = await render(<Route />);
    const actions = within(screen.getByTestId('key-form-actions'));
    expect(actions.getByText('common.offlineSharedReadOnly')).toBeTruthy();
    expect(actions.getByRole('button')).toBeDisabled();
  });
});

it('moves confirmation with the opening iOS keyboard without overshooting or retaining an inset', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  mockKeyboardState.value = 1;
  const screen = await render(<CheckOutKeyRoute />);
  await act(async () => {
    DeviceEventEmitter.emit('keyboardWillShow', {
      duration: 250,
      endCoordinates: { screenX: 0, screenY: 520, width: 390, height: 330 },
    });
  });
  const moveTo = async (height: number) => {
    mockKeyboardHeight.value = height;
    await screen.rerender(<CheckOutKeyRoute />);
    return StyleSheet.flatten(screen.getByTestId('key-form').props.style).paddingBottom;
  };
  expect(await moveTo(28)).toBe(0);
  expect(await moveTo(0)).toBe(0);
  // A missed frame followed by a smaller step must not move the button down.
  const first = await moveTo(65);
  expect(first).toBeGreaterThan(35);
  const afterJump = await moveTo(138);
  expect(afterJump).toBeGreaterThan(first);
  expect(await moveTo(170)).toBeGreaterThan(afterJump);
  const nearEnd = await moveTo(310);
  expect(nearEnd).toBeGreaterThanOrEqual(280);
  expect(nearEnd).toBeLessThanOrEqual(300);
  mockKeyboardState.value = 2;
  expect(await moveTo(330)).toBe(300);
  mockKeyboardState.value = 3;
  expect(await moveTo(90)).toBe(60);
  expect(await moveTo(0)).toBe(0);
});

const dateFields = ['loan.checkedOutAt', 'loan.expectedReturnAt'];

it.each(dateFields)('dismisses the keyboard when opening %s on iOS', async (label) => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  const screen = await render(<CheckOutKeyRoute />);
  await fireEvent.changeText(screen.getByLabelText('loan.borrowerName'), 'Borrower');
  await fireEvent.press(screen.getByRole('button', { name: label }));
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('date-time-picker-modal')).toBeTruthy();
  await fireEvent.press(screen.getByText('common.cancel'));
  expect(screen.queryByTestId('date-time-picker-modal')).toBeNull();
  expect(screen.getByDisplayValue('Borrower')).toBeTruthy();
});

it.each(dateFields)('dismisses the keyboard and commits %s only after both Android picker stages', async (label) => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  const screen = await render(<CheckOutKeyRoute />);
  await fireEvent.changeText(screen.getByLabelText('loan.borrowerName'), 'Borrower');
  const field = () => screen.getByRole('button', { name: label });
  await fireEvent.press(field());
  expect(dismiss).toHaveBeenCalledTimes(1);
  const selected = new Date(screen.getByTestId('picker-date').props.value);
  selected.setDate(selected.getDate() + 2);
  await fireEvent(screen.getByTestId('picker-date'), 'change', { type: 'set' }, selected);
  selected.setHours(14, 25);
  await fireEvent(screen.getByTestId('picker-time'), 'change', { type: 'set' }, selected);
  expect(screen.queryByTestId('picker-time')).toBeNull();
  const formatted = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(selected);
  expect(within(field()).getByText(formatted)).toBeTruthy();

  for (const stage of ['date', 'time']) {
    await fireEvent.press(field());
    if (stage === 'time') {
      const changed = new Date(selected);
      changed.setDate(changed.getDate() + 1);
      await fireEvent(screen.getByTestId('picker-date'), 'change', { type: 'set' }, changed);
    }
    await fireEvent(screen.getByTestId(`picker-${stage}`), 'change', { type: 'dismissed' });
    expect(screen.queryByTestId('picker-date')).toBeNull();
    expect(screen.queryByTestId('picker-time')).toBeNull();
    expect(within(field()).getByText(formatted)).toBeTruthy();
    expect(screen.getByDisplayValue('Borrower')).toBeTruthy();
  }
});

it('dismisses the keyboard for quick return choices without opening a picker', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  const screen = await render(<CheckOutKeyRoute />);
  await fireEvent.press(screen.getAllByText('loan.quickReturnDays')[0]!);
  await fireEvent.press(screen.getByText('loan.quickNoExpectedReturn'));
  expect(dismiss).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId('date-time-picker-modal')).toBeNull();
});

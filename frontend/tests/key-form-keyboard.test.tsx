import { act, fireEvent, render, within } from '@testing-library/react-native';
import { DeviceEventEmitter, Platform, StyleSheet } from 'react-native';

import AddKeyRoute from '../src/app/(details)/cabinets/[cabinetId]/keys/new';
import CheckOutKeyRoute from '../src/app/(details)/cabinets/[cabinetId]/loans/[keyId]';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn() },
  useLocalSearchParams: () => ({ cabinetId: 'cabinet', keyId: 'key', slotId: 'slot' }),
}));
jest.mock('@/api/config', () => ({ apiConfig: {} }));
jest.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/ui/date-time-field', () => ({ DateTimeField: () => null }));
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
  offlineWritableCabinetIds: [],
};
const originalOS = Platform.OS;

afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  mockApp.isOffline = false;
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
      const event = platform === 'ios' ? 'keyboardWill' : 'keyboardDid';
      await act(async () => {
        DeviceEventEmitter.emit(event + (height ? 'Show' : 'Hide'), {
          duration: 0,
          endCoordinates: { screenX: 0, screenY: 850 - height, width: 390, height },
        });
      });
      // The outer safe area already accounts for the bottom 30 points.
      expect(StyleSheet.flatten(form.props.style).paddingBottom).toBe(Math.max(0, height - 30));
      expect(screen.getByText(submit)).toBe(within(actions).getByText(submit));
    };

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

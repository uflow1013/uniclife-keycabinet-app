import { act, fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';

import { ApiError } from '../src/api/client';
import CheckOutKeyRoute from '../src/app/(details)/cabinets/[cabinetId]/loans/[keyId]';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn() },
  useLocalSearchParams: () => ({ cabinetId: 'cabinet', keyId: 'key' }),
}));
jest.mock('@/api/config', () => ({ apiConfig: {} }));
jest.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/features/cabinet-prototype/components/key-form-container', () => ({
  KeyFormContainer: jest.requireActual('react-native').View,
}));
jest.mock('@/components/ui/date-time-field', () => ({ DateTimeField: () => null }));
jest.mock('@/features/cabinet-prototype/components/event-list', () => ({ PrototypeEventList: () => null }));
jest.mock('@/features/cabinet-prototype/use-prototype-app', () => ({
  usePrototypeApp: () => mockApp,
}));

const mockApp = {
  currentUserId: 'member',
  cabinets: [{ id: 'cabinet', name: 'Cabinet' }],
  keys: [{ id: 'key', cabinetId: 'cabinet', name: 'Key', status: 'available', note: '' }],
  events: [],
  checkoutKey: jest.fn(),
};

async function submitCheckout() {
  const screen = await render(<CheckOutKeyRoute />);
  await fireEvent.changeText(screen.getByLabelText('loan.borrowerName'), 'Borrower');
  await fireEvent.press(screen.getByText('loan.confirmCheckout'));
  return screen;
}

describe('checkout submission', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockApp.keys[0]!.status = 'available';
  });

  it('only shows progress and then success when the key changes during refresh', async () => {
    let complete!: () => void;
    mockApp.checkoutKey.mockReturnValueOnce(new Promise<void>((resolve) => { complete = resolve; }));
    const screen = await submitCheckout();
    expect(screen.getByText('loan.submitting')).toBeTruthy();
    expect(screen.queryByText('loan.confirmCheckout')).toBeNull();

    mockApp.keys[0]!.status = 'checkedOut';
    await screen.rerender(<CheckOutKeyRoute />);
    expect(screen.getByText('loan.submitting')).toBeTruthy();
    expect(screen.queryByText('loan.unavailableTitle')).toBeNull();

    await act(async () => { complete(); });
    expect(screen.getByText('loan.checkedOutTitle')).toBeTruthy();
    expect(screen.queryByText('loan.unavailableTitle')).toBeNull();
    expect(screen.queryByText('loan.submitting')).toBeNull();
    expect(router.back).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('loan.done'));
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('allows back during a slow write and reuses the request if the key is reopened', async () => {
    let complete!: () => void;
    mockApp.checkoutKey.mockReturnValueOnce(new Promise<void>((resolve) => { complete = resolve; }));
    const screen = await submitCheckout();
    expect(screen.getByText('loan.checkOutTitle')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'auth.common.back' }));
    expect(router.back).toHaveBeenCalledTimes(1);
    await screen.unmount();

    const reopened = await render(<CheckOutKeyRoute />);
    expect(reopened.getByText('loan.submitting')).toBeTruthy();
    expect(reopened.queryByText('loan.confirmCheckout')).toBeNull();
    expect(mockApp.checkoutKey).toHaveBeenCalledTimes(1);
    await act(async () => { complete(); });
    expect(reopened.getByText('loan.checkedOutTitle')).toBeTruthy();
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('reports an actual conflict without showing success', async () => {
    mockApp.checkoutKey.mockRejectedValueOnce(new ApiError(409, 'KEY_NOT_AVAILABLE', 'In use'));
    const screen = await submitCheckout();
    expect(screen.getByText('loan.unavailableTitle')).toBeTruthy();
    expect(screen.queryByText('loan.checkedOutTitle')).toBeNull();
    expect(screen.queryByText('loan.actionFailedTitle')).toBeNull();
  });

  it('preserves form input after a failed write', async () => {
    mockApp.checkoutKey.mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'No permission'));
    const screen = await submitCheckout();
    expect(screen.getByText('errors.forbidden')).toBeTruthy();
    expect(screen.queryByText('loan.checkedOutTitle')).toBeNull();
    await fireEvent.press(screen.getByText('loan.done'));
    expect(screen.getByDisplayValue('Borrower')).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
  });
});

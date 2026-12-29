import { act, fireEvent, render, within } from '@testing-library/react-native';
import { DeviceEventEmitter, Platform, StyleSheet } from 'react-native';

import { ApiError } from '../src/api/client';
import { ScanFlow } from '../src/features/scan/components/scan-flow';

const mockCode = 'uniclife://cabinet/v1/init/TEST/TEST-PRODUCT-0001';
const mockJoinCode = 'uniclife://cabinet/v1/join/test-invitation-00000000000000000000';
const mockResolve = jest.fn();
const mockInitialize = jest.fn();
const mockJoin = jest.fn();
const mockRefresh = jest.fn();
const mockSetOfflineMode = jest.fn();
const mockLaunchScanner = jest.fn();
const mockDismissScanner = jest.fn();
const mockScannerSubscriptionRemove = jest.fn();
const mockRouter = { back: jest.fn(), push: jest.fn(), replace: jest.fn() };
const originalPlatformOS = Platform.OS;
let mockOnline = true;
let mockOfflineMode = false;
let mockModernScannerAvailable = false;
let mockModernScannerListener: ((event: { data: string }) => void) | undefined;
const mockActions = {
  resolveQr: mockResolve,
  initializeCabinet: mockInitialize,
  joinCabinet: mockJoin,
  refreshIfStale: mockRefresh,
  setOfflineMode: mockSetOfflineMode,
};
jest.mock('@/app-state', () => ({
  useApp: () => ({
    actions: mockActions,
    currentUser: { id: 'test-user' },
    state: {
      hydrated: true,
      online: mockOnline,
      offlineMode: mockOfflineMode,
      sessionStatus: 'authenticated',
      qrs: [],
    },
  }),
}));
jest.mock('@/api/config', () => ({ apiConfig: { baseUrl: 'https://example.com/api/v1' } }));
jest.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }), translate: (key: string) => key }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => mockRouter,
  useIsFocused: () => true,
}));
jest.mock('@/features/scan/use-camera-access', () => ({
  useCameraAccess: () => ({ active: true, generation: 1, permission: { granted: true }, requestPermission: jest.fn() }),
}));
jest.mock('expo-camera', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const MockCameraView = (props: Record<string, unknown>) => React.createElement(View, props);
  Object.defineProperty(MockCameraView, 'isModernBarcodeScannerAvailable', {
    get: () => mockModernScannerAvailable,
  });
  Object.assign(MockCameraView, {
    dismissScanner: (...args: unknown[]) => mockDismissScanner(...args),
    launchScanner: (...args: unknown[]) => mockLaunchScanner(...args),
    onModernBarcodeScanned: (listener: (event: { data: string }) => void) => {
      mockModernScannerListener = listener;
      return { remove: mockScannerSubscriptionRemove };
    },
  });
  return { CameraView: MockCameraView };
});
jest.mock('expo-image-picker', () => ({}));
jest.mock('@/components/ui/product-image', () => ({ ProductImage: () => null }));

beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  jest.clearAllMocks();
  mockResolve.mockReset();
  mockInitialize.mockReset();
  mockJoin.mockReset();
  mockRefresh.mockReset();
  mockSetOfflineMode.mockReset();
  mockOnline = true;
  mockOfflineMode = false;
  mockModernScannerAvailable = false;
  mockModernScannerListener = undefined;
  mockLaunchScanner.mockResolvedValue(undefined);
  mockDismissScanner.mockResolvedValue(undefined);
  mockResolve.mockResolvedValue({
    kind: 'initialize',
    qr: { code: mockCode },
    sku: { name: 'Test cabinet', sku: 'TEST', model: 'TEST', color: 'Black', capacity: 10 },
  });
  mockInitialize.mockResolvedValue({});
  mockJoin.mockResolvedValue({});
  mockRefresh.mockResolvedValue(undefined);
  mockSetOfflineMode.mockResolvedValue(undefined);
});

async function scan(screen: Awaited<ReturnType<typeof render>>, code = mockCode) {
  await act(async () => {
    screen.getByTestId('product-qr-camera').props.onBarcodeScanned({ data: code });
  });
}

function resolveInvitation(alreadyMember = false) {
  mockResolve.mockResolvedValueOnce({
    kind: 'join',
    alreadyMember,
    cabinet: { id: 'test-shared-cabinet', name: 'Shared cabinet' },
    sku: { name: 'Test cabinet', sku: 'TEST', model: 'TEST', color: 'Black', capacity: 10 },
  });
}

afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  jest.useRealTimers();
});

it('uses the native system scanner first when it is available on iOS', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  mockModernScannerAvailable = true;
  jest.useFakeTimers();
  const screen = await render(<ScanFlow mode="initialize" />);

  expect(screen.queryByTestId('product-qr-camera')).toBeNull();
  expect(screen.getByText('scan.networkRequired')).toBeTruthy();
  expect(screen.getByText('scan.systemScannerTitle')).toBeTruthy();
  await act(async () => {
    await Promise.resolve();
  });
  expect(mockLaunchScanner).toHaveBeenCalledWith({ barcodeTypes: ['qr'] });

  await act(async () => {
    mockModernScannerListener?.({ data: mockCode });
  });
  expect(mockDismissScanner).toHaveBeenCalled();
  expect(mockResolve).toHaveBeenCalledWith({ code: mockCode });
});

it('uses the embedded Android camera even when the system scanner is available', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  mockModernScannerAvailable = true;
  const screen = await render(<ScanFlow mode="initialize" />);
  expect(mockLaunchScanner).not.toHaveBeenCalled();
  await scan(screen);
  expect(mockResolve).toHaveBeenCalledWith({ code: mockCode });
  expect(screen.getByRole('button', { name: 'cabinetScan.initializeAction' })).toBeEnabled();
});

it('stops waiting and offers recovery when the embedded camera never becomes ready', async () => {
  jest.useFakeTimers();
  const screen = await render(<ScanFlow mode="initialize" />);

  await act(async () => {
    await jest.advanceTimersByTimeAsync(4_000);
  });
  expect(screen.getByText('scan.cameraUnavailableTitle')).toBeTruthy();
  expect(screen.queryByTestId('product-qr-camera')).toBeNull();
});

it('retains the confirmation and idempotency key after a timed-out cabinet creation', async () => {
  mockInitialize.mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'timeout')).mockResolvedValueOnce({});
  const screen = await render(<ScanFlow mode="initialize" />);
  await act(async () => {
    screen.getByTestId('product-qr-camera').props.onBarcodeScanned({ data: mockCode });
  });
  await fireEvent.press(screen.getByRole('button', { name: 'cabinetScan.initializeAction' }));
  expect(screen.getByText('scan.offlineTitle')).toBeTruthy();
  const request = mockInitialize.mock.calls[0][0];
  expect(request.requestId).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'common.retry' }));
  expect(screen.getByText('Test cabinet')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'cabinetScan.initializeAction' }));
  expect(mockInitialize).toHaveBeenCalledTimes(2);
  expect(mockInitialize.mock.calls[1][0]).toEqual(request);
  expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)');
});

it.each([
  [500, 'INTERNAL_ERROR', 'scan.actionFailed'],
  [403, 'FORBIDDEN', 'errors.forbidden'],
] as const)('retains a timed-out initialization through a failed HTTP %s recovery', async (status, code, explanation) => {
  mockInitialize
    .mockRejectedValueOnce(new ApiError(0, 'REQUEST_TIMEOUT', 'timeout'))
    .mockResolvedValueOnce({});
  mockRefresh
    .mockRejectedValueOnce(new ApiError(status, code, 'recovery failed'))
    .mockImplementationOnce(async () => {
      mockOnline = true;
    });
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);
  await fireEvent.changeText(screen.getByLabelText('scan.cabinetName'), 'Front desk');
  await fireEvent.press(screen.getByRole('button', { name: 'cabinetScan.initializeAction' }));
  const originalRequest = mockInitialize.mock.calls[0][0];
  expect(originalRequest.requestId).toBeTruthy();

  mockOnline = false;
  await screen.rerender(<ScanFlow mode="initialize" />);
  await fireEvent.press(screen.getByRole('button', { name: 'common.retry' }));
  expect(screen.getByText(explanation)).toBeTruthy();
  expect(screen.queryByText('scan.offlineTitle')).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'common.retry' }));
  expect(screen.getByText('scan.offlineTitle')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'common.retry' }));
  await screen.rerender(<ScanFlow mode="initialize" />);
  expect(screen.getByText('Test cabinet')).toBeTruthy();
  expect(screen.getByLabelText('scan.cabinetName').props.value).toBe('Front desk');

  await fireEvent.press(screen.getByRole('button', { name: 'cabinetScan.initializeAction' }));
  expect(mockRefresh).toHaveBeenCalledTimes(2);
  expect(mockResolve).toHaveBeenCalledTimes(1);
  expect(mockInitialize).toHaveBeenCalledTimes(2);
  expect(mockInitialize.mock.calls[1][0]).toEqual(originalRequest);
  expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)');
});

it('unlocks the camera automatically after an offline QR lookup and network recovery', async () => {
  mockResolve.mockRejectedValueOnce(new ApiError(0, 'OFFLINE', 'offline'));
  const screen = await render(<ScanFlow mode="initialize" />);
  await act(async () => {
    screen.getByTestId('product-qr-camera').props.onBarcodeScanned({ data: mockCode });
  });
  mockOnline = false;
  await screen.rerender(<ScanFlow mode="initialize" />);
  expect(screen.getByText('scan.offlineTitle')).toBeTruthy();
  mockOnline = true;
  await screen.rerender(<ScanFlow mode="initialize" />);
  await act(async () => {
    screen.getByTestId('product-qr-camera').props.onBarcodeScanned({ data: mockCode });
  });
  expect(mockResolve).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Test cabinet')).toBeTruthy();
});

it.each([
  ['an unrelated URL', 'https://example.com/download'],
  ['plain text', 'not a cabinet QR'],
  ['an empty code', '   '],
  ['a malformed product code', 'uniclife://cabinet/v1/init/TEST/short'],
  ['a malformed invitation', 'uniclife://cabinet/v1/join/short'],
])('explains %s locally without making a QR lookup', async (_description, code) => {
  const screen = await render(<ScanFlow mode="auto" />);
  await scan(screen, code);

  expect(screen.getByText('scan.invalidTitle')).toBeTruthy();
  expect(screen.getByText('scan.invalidDescription')).toBeTruthy();
  expect(screen.queryByText('scan.actionFailed')).toBeNull();
  expect(screen.queryByText('scan.offlineTitle')).toBeNull();
  expect(mockResolve).not.toHaveBeenCalled();
});

it('keeps the invalid-code explanation until the user chooses to retry', async () => {
  jest.useFakeTimers();
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen, 'https://example.com');

  await act(async () => {
    await jest.advanceTimersByTimeAsync(5_000);
  });
  expect(screen.getByText('scan.invalidDescription')).toBeTruthy();
  expect(screen.queryByTestId('product-qr-camera')).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'common.retry' }));
  expect(screen.getByTestId('product-qr-camera')).toBeTruthy();
  await scan(screen);
  expect(screen.getByText('Test cabinet')).toBeTruthy();
});

it('trims supported codes before resolving them', async () => {
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen, `  ${mockCode}\n`);
  expect(mockResolve).toHaveBeenCalledWith({ code: mockCode });
  expect(screen.getByText('Test cabinet')).toBeTruthy();
});

it.each([
  ['join', mockCode, 'scan.productQrInJoinDescription'],
  ['initialize', mockJoinCode, 'scan.joinQrInInitializeDescription'],
] as const)('explains the wrong QR type in %s mode', async (mode, code, description) => {
  const screen = await render(<ScanFlow mode={mode} />);
  await scan(screen, code);
  expect(screen.getByText(description)).toBeTruthy();
  expect(screen.queryByText('scan.actionFailed')).toBeNull();
  expect(screen.queryByText('scan.offlineTitle')).toBeNull();
  expect(mockResolve).not.toHaveBeenCalled();
});

it.each([
  [400, 'VALIDATION_ERROR'],
  [404, 'QR_NOT_FOUND'],
  [409, 'QR_DISABLED'],
  [404, 'SKU_NOT_FOUND'],
  [404, 'CABINET_NOT_FOUND'],
  [409, 'JOIN_INVITATION_EXPIRED'],
  [409, 'JOIN_INVITATION_USED'],
  [409, 'JOIN_INVITATION_REVOKED'],
])('shows an invalid-code explanation for lookup error %s %s', async (status, code) => {
  mockResolve.mockRejectedValueOnce(new ApiError(status, code, 'rejected'));
  const screen = await render(<ScanFlow mode="auto" />);
  await scan(screen, code.startsWith('JOIN_INVITATION_') ? mockJoinCode : mockCode);

  expect(screen.getByText('scan.invalidTitle')).toBeTruthy();
  expect(screen.getByText('scan.invalidDescription')).toBeTruthy();
  expect(screen.queryByText('scan.actionFailed')).toBeNull();
  expect(screen.queryByText('scan.offlineTitle')).toBeNull();
});

it.each(['OFFLINE', 'REQUEST_TIMEOUT'])('shows network recovery only for the network error %s', async (code) => {
  mockResolve.mockRejectedValueOnce(new ApiError(0, code, 'unavailable'));
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);

  expect(screen.getByText('scan.offlineTitle')).toBeTruthy();
  expect(screen.getByText('scan.offlineDescription')).toBeTruthy();
  expect(screen.queryByText('scan.invalidTitle')).toBeNull();
  expect(screen.queryByText('scan.actionFailed')).toBeNull();
});

it.each(['auto', 'initialize', 'join'] as const)(
  'prompts to reconnect before opening the scanner for %s in explicit offline mode',
  async (mode) => {
    mockOnline = false;
    mockOfflineMode = true;
    mockModernScannerAvailable = true;
    const screen = await render(<ScanFlow mode={mode} />);

    expect(screen.getByText('scan.offlineDescription')).toBeTruthy();
    expect(screen.queryByText('scan.networkRequired')).toBeNull();
    expect(screen.queryByTestId('product-qr-camera')).toBeNull();
    expect(screen.queryByText('scan.chooseQrImage')).toBeNull();
    expect(mockLaunchScanner).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'common.offlineUseSwitch' }));

    expect(mockSetOfflineMode).toHaveBeenCalledWith({ enabled: false });
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(mockResolve).not.toHaveBeenCalled();
  },
);

it.each(['SESSION_REQUIRED', 'SESSION_EXPIRED', 'UNAUTHORIZED'])('requests sign-in for an unauthorized lookup: %s', async (code) => {
  mockResolve.mockRejectedValueOnce(new ApiError(401, code, 'unauthorized'));
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);

  expect(screen.getByText('scan.sessionExpiredTitle')).toBeTruthy();
  expect(screen.queryByText('scan.offlineTitle')).toBeNull();
  expect(screen.queryByText('scan.invalidTitle')).toBeNull();
});

it('explains permission denial without calling it a network problem', async () => {
  mockResolve.mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'forbidden'));
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);

  expect(screen.getByText('errors.forbidden')).toBeTruthy();
  expect(screen.queryByText('scan.offlineTitle')).toBeNull();
  expect(screen.queryByText('scan.invalidTitle')).toBeNull();
});

it.each([
  ['HTTP 500', new ApiError(500, 'INTERNAL_ERROR', 'server error')],
  ['HTTP 502', new ApiError(502, 'INVALID_RESPONSE', 'gateway error')],
  ['unexpected error', new Error('unexpected error')],
] as const)('keeps %s separate from invalid codes and network failures', async (_description, error) => {
  mockResolve.mockRejectedValueOnce(error);
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);

  expect(screen.getByText('scan.actionFailed')).toBeTruthy();
  expect(screen.queryByText('scan.offlineTitle')).toBeNull();
  expect(screen.queryByText('scan.invalidTitle')).toBeNull();
});

it.each([
  [401, new ApiError(401, 'SESSION_EXPIRED', 'expired'), 'scan.sessionExpiredTitle'],
  [500, new ApiError(500, 'INTERNAL_ERROR', 'server error'), 'scan.actionFailed'],
] as const)('classifies a failed network retry by its actual HTTP %s cause', async (_status, error, explanation) => {
  mockResolve.mockRejectedValueOnce(new ApiError(0, 'OFFLINE', 'offline'));
  mockRefresh.mockRejectedValueOnce(error);
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);
  mockOnline = false;
  await screen.rerender(<ScanFlow mode="initialize" />);
  await fireEvent.press(screen.getByRole('button', { name: 'common.retry' }));

  expect(screen.getByText(explanation)).toBeTruthy();
  expect(screen.queryByText('scan.offlineTitle')).toBeNull();
});

it('keeps initialization parameter errors separate from invalid QR errors', async () => {
  mockInitialize.mockRejectedValueOnce(new ApiError(400, 'VALIDATION_ERROR', 'invalid cabinet name'));
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);
  await fireEvent.press(screen.getByRole('button', { name: 'cabinetScan.initializeAction' }));

  expect(screen.getByText('scan.actionFailed')).toBeTruthy();
  expect(screen.queryByText('scan.invalidTitle')).toBeNull();
  expect(screen.queryByText('scan.offlineTitle')).toBeNull();
});

it.each([
  ['ios', 'initialize', false, 'cabinetScan.initializeAction'],
  ['ios', 'join', false, 'cabinetScan.joinAction'],
  ['ios', 'join', true, 'scan.openCabinet'],
  ['android', 'initialize', false, 'cabinetScan.initializeAction'],
  ['android', 'join', false, 'cabinetScan.joinAction'],
  ['android', 'join', true, 'scan.openCabinet'],
] as const)('keeps %s %s actions fixed with keyboard avoidance and a bottom safe area', async (platform, mode, alreadyMember, primaryLabel) => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
  if (mode === 'join') resolveInvitation(alreadyMember);
  const screen = await render(<ScanFlow mode={mode} />);
  expect(screen.queryByTestId('scan-confirmation-actions')).toBeNull();
  await scan(screen, mode === 'join' ? mockJoinCode : mockCode);

  const content = within(screen.getByTestId('scan-content'));
  const actions = within(screen.getByTestId('scan-confirmation-actions'));
  expect(content.getByText('Test cabinet')).toBeTruthy();
  expect(content.queryByRole('button', { name: primaryLabel })).toBeNull();
  expect(content.queryByRole('button', { name: 'scan.scanAnother' })).toBeNull();
  expect(actions.getByRole('button', { name: primaryLabel })).toBeTruthy();
  expect(actions.getByRole('button', { name: 'scan.scanAnother' })).toBeTruthy();
  expect(screen.getByTestId('scan-confirmation-actions').parent?.props.edges).toMatchObject({
    bottom: 'additive',
  });

  await fireEvent(screen.root!, 'layout', {
    persist: () => undefined,
    nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 720 } },
  });
  await act(async () => {
    DeviceEventEmitter.emit(platform === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', {
      duration: 0,
      endCoordinates: { screenX: 0, screenY: 420, width: 360, height: 300 },
    });
  });
  expect(StyleSheet.flatten(screen.root!.props.style)).toMatchObject(
    platform === 'ios' ? { paddingBottom: 300 } : { height: 420 },
  );
  expect(within(screen.getByTestId('scan-confirmation-actions')).getByRole('button', { name: primaryLabel })).toBeTruthy();
  await act(async () => {
    DeviceEventEmitter.emit(platform === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', {
      duration: 0,
      endCoordinates: { screenX: 0, screenY: 720, width: 360, height: 0 },
    });
  });
});

it('submits the edited cabinet name from the fixed initialization action', async () => {
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);
  await fireEvent.changeText(screen.getByLabelText('scan.cabinetName'), '  Front desk  ');
  await fireEvent.press(screen.getByRole('button', { name: 'cabinetScan.initializeAction' }));

  expect(mockInitialize).toHaveBeenCalledWith(expect.objectContaining({
    name: 'Front desk',
    productQrCode: mockCode,
    requestId: expect.any(String),
  }));
  expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)');
});

it('returns to scanning from the fixed secondary action', async () => {
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);
  await fireEvent.press(screen.getByRole('button', { name: 'scan.scanAnother' }));

  expect(screen.queryByTestId('scan-confirmation-actions')).toBeNull();
  expect(screen.getByTestId('product-qr-camera')).toBeTruthy();
  expect(mockInitialize).not.toHaveBeenCalled();
  await scan(screen);
  expect(mockResolve).toHaveBeenCalledTimes(2);
});

it('joins another cabinet from a fixed action alongside continue scanning', async () => {
  resolveInvitation();
  const screen = await render(<ScanFlow mode="join" />);
  await scan(screen, mockJoinCode);

  const actions = within(screen.getByTestId('scan-confirmation-actions'));
  expect(within(screen.getByTestId('scan-content')).queryByRole('button', { name: 'cabinetScan.joinAction' })).toBeNull();
  expect(actions.getByRole('button', { name: 'scan.scanAnother' })).toBeTruthy();
  await fireEvent.press(actions.getByRole('button', { name: 'cabinetScan.joinAction' }));

  expect(mockJoin).toHaveBeenCalledWith({ joinQrCode: mockJoinCode, requestId: expect.any(String) });
  expect(mockInitialize).not.toHaveBeenCalled();
  expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)');
});

it('offers an existing member a fixed open-cabinet action', async () => {
  resolveInvitation(true);
  const screen = await render(<ScanFlow mode="join" />);
  await scan(screen, mockJoinCode);

  const actions = within(screen.getByTestId('scan-confirmation-actions'));
  expect(screen.getByText('scan.alreadyBoundDescription')).toBeTruthy();
  expect(actions.getByRole('button', { name: 'scan.scanAnother' })).toBeTruthy();
  await fireEvent.press(actions.getByRole('button', { name: 'scan.openCabinet' }));

  expect(mockRouter.push).toHaveBeenCalledWith({
    pathname: '/cabinets/[cabinetId]',
    params: { cabinetId: 'test-shared-cabinet' },
  });
  expect(mockJoin).not.toHaveBeenCalled();
});

it('disables both fixed actions while initialization is being submitted', async () => {
  let finishInitialization!: (value: object) => void;
  mockInitialize.mockImplementationOnce(() => new Promise((resolve) => {
    finishInitialization = resolve;
  }));
  const screen = await render(<ScanFlow mode="initialize" />);
  await scan(screen);
  await fireEvent.press(screen.getByRole('button', { name: 'cabinetScan.initializeAction' }));

  const actions = within(screen.getByTestId('scan-confirmation-actions'));
  expect(actions.getByRole('button', { name: 'scan.binding' })).toBeDisabled();
  expect(actions.getByRole('button', { name: 'scan.scanAnother' })).toBeDisabled();
  await fireEvent.press(actions.getByRole('button', { name: 'scan.scanAnother' }));
  expect(screen.getByText('Test cabinet')).toBeTruthy();

  await act(async () => finishInitialization({}));
  expect(mockInitialize).toHaveBeenCalledTimes(1);
  expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)');
});

import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import * as Updates from 'expo-updates';

import UpdatesRoute from '@/app/(details)/account/updates';
import { useAppUpdates } from '@/features/app-refresh/use-app-updates';
import { formatLocalizedDateTime, I18nProvider } from '@/i18n';
import { zhCN } from '@/i18n/translations/zh-cn';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'zh-CN', languageCode: 'zh' }],
  useLocales: () => [{ languageTag: 'zh-CN', languageCode: 'zh' }],
}));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useRouter: () => ({ back: jest.fn() }) }));
jest.mock('@/components/ui/app-icon', () => ({ AppIcon: () => null }));
jest.mock('expo-updates', () => ({
  get isEnabled() { return mockEnabled; },
  channel: 'production',
  useUpdates: jest.fn(),
  checkForUpdateAsync: jest.fn(),
  fetchUpdateAsync: jest.fn(),
  reloadAsync: jest.fn(),
  UpdateCheckResultNotAvailableReason: { UPDATE_PREVIOUSLY_FAILED: 'updatePreviouslyFailed' },
}));

let mockEnabled = true;
const labels = zhCN.account.updates;
const running = {
  runtimeVersion: '1.2.2',
  updateId: 'running-update',
  createdAt: new Date('2026-11-11T10:45:00Z'),
  isEmbeddedLaunch: false,
  isEmergencyLaunch: false,
  emergencyLaunchReason: null,
};
const native = (overrides: Partial<Updates.UseUpdatesReturnType> = {}) => {
  jest.mocked(Updates.useUpdates).mockReturnValue({
    currentlyRunning: running,
    isUpdateAvailable: false,
    isUpdatePending: false,
    isStartupProcedureRunning: false,
    isChecking: false,
    isDownloading: false,
    isRestarting: false,
    restartCount: 0,
    ...overrides,
  });
};
const route = () => <I18nProvider><UpdatesRoute /></I18nProvider>;
const check = jest.mocked(Updates.checkForUpdateAsync);
const download = jest.mocked(Updates.fetchUpdateAsync);
const reload = jest.mocked(Updates.reloadAsync);

beforeEach(() => {
  jest.clearAllMocks();
  check.mockReset();
  download.mockReset();
  reload.mockReset();
  mockEnabled = true;
  native();
});

it('shows the running version and waits for an explicit download and restart', async () => {
  check.mockResolvedValue({ isAvailable: true, isRollBackToEmbedded: false, manifest: { id: 'new' } });
  download.mockResolvedValue({ isNew: true, isRollBackToEmbedded: false, manifest: { id: 'new' } });
  const page = await render(route());
  expect(page.getByText('1.2.2')).toBeTruthy();
  const updatedAt = formatLocalizedDateTime('zh-CN', running.createdAt);
  expect(page.getByText(labels.updatedAt)).toBeTruthy();
  expect(page.getByText(updatedAt)).toBeTruthy();
  expect(page.queryByText(running.updateId)).toBeNull();
  expect(page.queryByText('热更新 ID')).toBeNull();
  expect(page.getByText(labels.idle)).toBeTruthy();
  await fireEvent.press(page.getByTestId('updates-action'));
  expect(page.getByText(labels.available)).toBeTruthy();
  expect(download).not.toHaveBeenCalled();
  await fireEvent.press(page.getByText(labels.download));
  expect(page.getByText(labels.ready)).toBeTruthy();
  expect(page.getByText(updatedAt)).toBeTruthy();
  expect(page.queryByText(running.updateId)).toBeNull();
  expect(reload).not.toHaveBeenCalled();
  await fireEvent.press(page.getByText(labels.restart));
  expect(reload).toHaveBeenCalledTimes(1);
});

it('displays native background progress and a pending update when reopening the page', async () => {
  native({ isStartupProcedureRunning: true, isDownloading: true, downloadProgress: 0.42 });
  const page = await render(route());
  expect(page.getByRole('progressbar').props.accessibilityValue.now).toBe(42);
  expect(page.getByText('42%')).toBeTruthy();
  expect(page.queryByTestId('updates-action')).toBeNull();
  native({ isDownloading: true });
  await page.rerender(route());
  expect(page.getByText(labels.downloading)).toBeTruthy();
  expect(page.queryByText('42%')).toBeNull();
  native({ isUpdatePending: true, isUpdateAvailable: true, lastCheckForUpdateTimeSinceRestart: new Date() });
  await page.rerender(route());
  expect(page.getByText(labels.lastChecked)).toBeTruthy();
  expect(page.getByText(labels.restart)).toBeTruthy();
  expect(download).not.toHaveBeenCalled();
  reload.mockRejectedValueOnce(new Error('unable to restart'));
  await fireEvent.press(page.getByText(labels.restart));
  expect(page.getByText(labels.restartManually)).toBeTruthy();
  await fireEvent.press(page.getByText(labels.retry));
  expect(reload).toHaveBeenCalledTimes(2);
});

it('handles a failed automatic check and clears the error when retrying', async () => {
  native({ checkError: new Error('The Internet connection appears to be offline.') });
  const pending = Promise.withResolvers<Updates.UpdateCheckResult>();
  check.mockReturnValueOnce(pending.promise);
  const page = await render(route());
  expect(page.getByText(labels.checkFailed)).toBeTruthy();
  expect(page.getByText(labels.network)).toBeTruthy();
  await fireEvent.press(page.getByText(labels.retry));
  expect(check).toHaveBeenCalledTimes(1);
  expect(page.getByText(labels.checking)).toBeTruthy();
  expect(page.queryByTestId('updates-action')).toBeNull();
  expect(page.queryByText(labels.network)).toBeNull();
  await act(() => pending.resolve({ isAvailable: false, isRollBackToEmbedded: false, reason: 'noUpdateAvailableOnServer' }));
  expect(page.getByText(labels.latest)).toBeTruthy();
});

it('ignores duplicate taps while a request is starting', async () => {
  check.mockRejectedValueOnce(new Error('The request timed out'));
  const { result } = await renderHook(useAppUpdates);
  await act(async () => {
    await Promise.all([result.current.run(), result.current.run()]);
  });
  expect(check).toHaveBeenCalledTimes(1);
  expect(result.current.reason.key).toBe('timeout');
});

it('reports an HTTP status without exposing server data and retries failed downloads', async () => {
  native({ isUpdateAvailable: true });
  download.mockRejectedValueOnce(new Error('HTTP response error 503: private server content'))
    .mockResolvedValueOnce({ isNew: true, isRollBackToEmbedded: false, manifest: { id: 'new' } });
  const page = await render(route());
  await fireEvent.press(page.getByText(labels.download));
  expect(page.getByText(labels.downloadFailed)).toBeTruthy();
  expect(page.getByText(/HTTP 503/)).toBeTruthy();
  expect(page.queryByText(/private server content/)).toBeNull();
  await fireEvent.press(page.getByText(labels.retry));
  expect(page.getByText(labels.ready)).toBeTruthy();
  expect(download).toHaveBeenCalledTimes(2);
});

it.each([
  ['The request timed out', labels.timeout],
  ['网络连接已中断', labels.network],
  ['未能连接到服务器。', labels.network],
  ['Service unavailable', labels.server],
  ['ENOSPC', labels.storage],
  ['Code signature validation failed', labels.invalid],
  ['private details', labels.unknown],
])('explains native download errors safely (%s)', async (message, reason) => {
  native({ downloadError: new Error(message) });
  const page = await render(route());
  expect(page.getByText(labels.downloadFailed)).toBeTruthy();
  expect(page.getByText(reason)).toBeTruthy();
});

it('never calls a previously failed build up to date', async () => {
  check.mockResolvedValueOnce({ isAvailable: false, reason: 'updatePreviouslyFailed' });
  const page = await render(route());
  await fireEvent.press(page.getByTestId('updates-action'));
  expect(page.getByText(labels.previousFailure)).toBeTruthy();
  expect(page.queryByText(labels.latest)).toBeNull();
});

it('identifies an emergency embedded launch and does not display its internal ID as a hot update', async () => {
  native({ currentlyRunning: { ...running, isEmergencyLaunch: true, isEmbeddedLaunch: true } });
  const page = await render(route());
  expect(page.getByText(formatLocalizedDateTime('zh-CN', running.createdAt))).toBeTruthy();
  expect(page.getByText(labels.launchFailed)).toBeTruthy();
  expect(page.queryByText(running.updateId)).toBeNull();
});

it('omits the update time when unavailable and never substitutes the last check time', async () => {
  native({ currentlyRunning: { ...running, createdAt: undefined }, lastCheckForUpdateTimeSinceRestart: new Date() });
  const page = await render(route());
  expect(page.getByText('1.2.2')).toBeTruthy();
  expect(page.getByText(labels.lastChecked)).toBeTruthy();
  expect(page.queryByText(labels.updatedAt)).toBeNull();
  expect(page.queryByText(running.updateId)).toBeNull();
});

it('explains disabled updates without showing an unusable action', async () => {
  mockEnabled = false;
  const page = await render(route());
  expect(page.getByText(labels.disabled)).toBeTruthy();
  expect(page.queryByTestId('updates-action')).toBeNull();
  expect(check).not.toHaveBeenCalled();
});

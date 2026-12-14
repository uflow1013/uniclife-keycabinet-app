import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Linking, Platform } from 'react-native';

import { getAndroidApkUpdate } from '@/api/android-release';
import { AndroidUpdatePrompt } from '@/features/app-refresh/android-update-prompt';

let mockChannel = 'production';
let mockLocale = 'en-US';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: {
      extra: {
        androidApkUpdates: {
          repository: 'example/keycabinet',
          downloadPage: 'https://example.github.io/keycabinet/android/',
        },
      },
    },
  },
}));
jest.mock('expo-updates', () => ({
  get channel() { return mockChannel; },
  runtimeVersion: '1.0.0',
}));
jest.mock('@/api/android-release', () => ({ getAndroidApkUpdate: jest.fn() }));
jest.mock('@/i18n', () => ({
  useTranslation: () => ({
    locale: mockLocale,
    t: (key: string, params?: { version: string }) => params ? `${key} ${params.version}` : key,
  }),
}));
jest.mock('@/components/ui/app-text', () => ({ AppText: jest.requireActual('react-native').Text }));
jest.mock('heroui-native', () => {
  const { Text, View } = jest.requireActual('react-native');
  const { createElement } = jest.requireActual('react');
  const Container = ({ children }: React.PropsWithChildren) => createElement(View, null, children);

  return {
    Dialog: Object.assign(Container, {
      Portal: Container,
      Overlay: () => null,
      Content: Container,
      Title: Text,
      Description: Text,
    }),
  };
});

describe('Android APK update prompt', () => {
  const originalPlatform = Platform.OS;
  const checkForUpdate = jest.mocked(getAndroidApkUpdate);

  beforeEach(async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    mockChannel = 'production';
    mockLocale = 'en-US';
    await AsyncStorage.clear();
    checkForUpdate.mockReset().mockResolvedValue('1.1.0');
    jest.spyOn(Linking, 'openURL').mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
    jest.restoreAllMocks();
  });

  it('shows the available version and opens the localized official download page', async () => {
    mockLocale = 'zh-TW';
    const prompt = await render(<AndroidUpdatePrompt />);

    expect(await prompt.findByText('androidUpdate.message 1.1.0')).toBeTruthy();
    expect(checkForUpdate).toHaveBeenCalledWith('example/keycabinet', '1.0.0');
    await fireEvent.press(prompt.getByRole('button', { name: 'androidUpdate.download' }));

    expect(Linking.openURL).toHaveBeenCalledWith('https://example.github.io/keycabinet/android/zh-cn/');
    expect(prompt.queryByText('androidUpdate.title')).toBeNull();
  });

  it('dismisses the prompt and remembers the reminder delay across launches', async () => {
    const prompt = await render(<AndroidUpdatePrompt />);
    const later = await prompt.findByRole('button', { name: 'androidUpdate.later' });
    await fireEvent.press(later);

    expect(prompt.queryByText('androidUpdate.title')).toBeNull();
    expect(Linking.openURL).not.toHaveBeenCalled();
    await prompt.unmount();

    const relaunched = await render(<AndroidUpdatePrompt />);
    expect(relaunched.queryByText('androidUpdate.title')).toBeNull();
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
  });

  it('keeps the prompt open so the user can retry opening the browser', async () => {
    jest.mocked(Linking.openURL).mockRejectedValueOnce(new Error('browser unavailable'));
    const prompt = await render(<AndroidUpdatePrompt />);
    const download = await prompt.findByRole('button', { name: 'androidUpdate.download' });
    await fireEvent.press(download);

    expect(await prompt.findByText('androidUpdate.openFailed')).toBeTruthy();
    await fireEvent.press(prompt.getByRole('button', { name: 'androidUpdate.download' }));

    expect(Linking.openURL).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(prompt.queryByText('androidUpdate.title')).toBeNull());
  });

  it.each([
    ['ios', 'production'],
    ['android', 'preview'],
  ] as const)('skips release checks on %s/%s', async (platform, updateChannel) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    mockChannel = updateChannel;

    const prompt = await render(<AndroidUpdatePrompt />);
    expect(prompt.queryByText('androidUpdate.title')).toBeNull();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

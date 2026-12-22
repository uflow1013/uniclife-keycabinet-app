import { Stack, ThemeProvider as NavigationThemeProvider, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { View } from 'react-native';
import 'react-native-reanimated';
import '../../global.css';

import { AppUiProvider } from '@/components/ui/app-ui-provider';
import { AppProvider, useApp } from '@/app-state';
import { I18nProvider, useTranslation } from '@/i18n';
import { NotificationsProvider } from '@/features/notifications/notifications-provider';
import { SystemNotifications } from '@/features/notifications/system-notifications';
import { AppUpdatesProvider } from '@/features/app-refresh/app-updates';
import { AppAutoRefresh } from '@/features/app-refresh/app-auto-refresh';
import { AndroidUpdatePrompt } from '@/features/app-refresh/android-update-prompt';
import { NetworkRecovery } from '@/features/app-refresh/network-recovery';
import { useAppTheme } from '@/styles/theme';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export const unstable_settings = {
  initialRouteName: 'index',
};

function AppNavigation() {
  const { t } = useTranslation();
  const { state } = useApp();
  const { mode, navigationTheme, palette } = useAppTheme();
  const segments: readonly string[] = useSegments();
  const isEntryRoute = segments.length === 0;
  const authenticated = state.sessionStatus === 'authenticated';

  useEffect(() => {
    if (state.hydrated && !isEntryRoute) SplashScreen.hide();
  }, [isEntryRoute, state.hydrated]);

  if (!state.hydrated) return null;

  return (
    <View
      className="flex-1 bg-background"
      style={{ flex: 1, backgroundColor: palette.background }}>
      <NavigationThemeProvider value={navigationTheme}>
        <Stack>
          <Stack.Screen name="index" options={{ animation: 'none', headerShown: false, headerShadowVisible: false }} />
          <Stack.Protected guard={!authenticated}>
            <Stack.Screen name="(auth)" options={{ headerShown: false,headerShadowVisible: false }} />
          </Stack.Protected>
          <Stack.Protected guard={authenticated}>
            <Stack.Screen name="onboarding" options={{ headerShown: false,headerShadowVisible: false }} />
            <Stack.Screen name="(tabs)" options={{ gestureEnabled: false, headerShown: false, headerShadowVisible: false }} />
            <Stack.Screen name="(details)" options={{ headerShown: false,headerShadowVisible: false }} />
            <Stack.Screen
              name="modal"
              options={{ presentation: 'modal', title: t('navigation.actionModal') }}
            />
          </Stack.Protected>
        </Stack>
        <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
        <AndroidUpdatePrompt />
      </NavigationThemeProvider>
    </View>
  );
}

export default function RootLayout() {
  return (
    <AppUiProvider>
      <I18nProvider>
        <AppProvider>
          <AppAutoRefresh />
          <NetworkRecovery />
          <AppUpdatesProvider>
            <NotificationsProvider>
              <SystemNotifications />
              <AppNavigation />
            </NotificationsProvider>
          </AppUpdatesProvider>
        </AppProvider>
      </I18nProvider>
    </AppUiProvider>
  );
}

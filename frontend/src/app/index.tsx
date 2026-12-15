import { Redirect } from 'expo-router';

import { useApp } from '@/app-state';

export default function AppEntryRoute() {
  const { state } = useApp();

  return state.sessionStatus === 'authenticated'
    ? <Redirect href="/(tabs)" />
    : <Redirect href="/(auth)/sign-in" />;
}

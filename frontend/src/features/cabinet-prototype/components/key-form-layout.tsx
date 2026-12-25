import type { PropsWithChildren } from 'react';
import { KeyboardAvoidingView, View } from 'react-native';

import { AppText } from '@/components/ui/app-text';
import { SafeAreaView } from '@/components/ui/safe-area-view';
import { useTranslation } from '@/i18n';

import { ActionButton } from './prototype-ui';

type KeyFormLayoutProps = PropsWithChildren<{
  busy?: boolean;
  icon: 'key' | 'checkOut';
  label: string;
  offlineActionsBlocked: boolean;
  onSubmit: () => void;
}>;

export function KeyFormLayout({
  busy, children, icon, label, offlineActionsBlocked, onSubmit,
}: KeyFormLayoutProps) {
  const { t } = useTranslation();

  // Keep one action outside the scroll view, independent of which input has focus.
  return (
    <SafeAreaView className="flex-1 bg-background">
      <KeyboardAvoidingView behavior="padding" className="flex-1" testID="key-form">
        {children}
        <View className="border-t border-line bg-background" testID="key-form-actions">
          <View className="mx-auto w-full max-w-content gap-2 px-screen py-2">
            {offlineActionsBlocked ? (
              <AppText variant="caption" tone="muted">{t('common.offlineSharedReadOnly')}</AppText>
            ) : null}
            <ActionButton disabled={busy || offlineActionsBlocked} icon={icon} label={label} onPress={onSubmit} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

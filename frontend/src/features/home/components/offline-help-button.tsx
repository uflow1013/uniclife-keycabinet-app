import { useState } from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';

import { useApp } from '@/app-state';
import { AppIcon } from '@/components/ui/app-icon';
import { AppText } from '@/components/ui/app-text';
import { useTranslation } from '@/i18n';

export function OfflineHelpButton() {
  const { actions } = useApp();
  const { t } = useTranslation();
  const [status, setStatus] = useState<'closed' | 'open' | 'syncing' | 'failed'>('closed');
  const syncing = status === 'syncing';
  const close = () => {
    if (!syncing) setStatus('closed');
  };
  const reconnect = async () => {
    if (syncing) return;
    setStatus('syncing');
    try {
      await actions.setOfflineMode({ enabled: false });
      setStatus('closed');
    } catch {
      setStatus('failed');
    }
  };

  return (
    <>
      <Pressable
        accessibilityLabel={t('home.offlineHelp.title')}
        accessibilityRole="button"
        className="h-11 w-11 items-center justify-center rounded-pill bg-brand-soft active:opacity-70"
        onPress={() => setStatus('open')}
        testID="home-offline-help-button">
        <AppIcon name="info" size={22} tone="brand" />
      </Pressable>
      {status !== 'closed' ? (
        <Modal animationType="fade" onRequestClose={close} transparent visible>
          <View accessibilityViewIsModal className="flex-1 items-center justify-center bg-backdrop px-screen py-8">
            <View className="max-h-full w-full max-w-content gap-4 rounded-card bg-surface p-5 shadow-card" testID="home-offline-help-modal">
              <View className="flex-row items-center gap-3">
                <View className="h-10 w-10 items-center justify-center rounded-pill bg-brand-soft">
                  <AppIcon name="offline" size={21} tone="brand" />
                </View>
                <AppText accessibilityRole="header" className="flex-1" variant="title" tone="foreground">
                  {t('home.offlineHelp.title')}
                </AppText>
              </View>
              <ScrollView className="shrink" contentContainerClassName="gap-4">
                <View className="gap-1">
                  <AppText variant="label" tone="brand">{t('home.offlineHelp.reconnectTitle')}</AppText>
                  <AppText>{t('home.offlineHelp.reconnect', { mode: t('common.offlineUseActive') })}</AppText>
                </View>
                <View className="gap-1">
                  <AppText variant="label" tone="success">{t('home.offlineHelp.availableTitle')}</AppText>
                  <AppText>{t('home.offlineHelp.available')}</AppText>
                </View>
                <View className="gap-1">
                  <AppText variant="label" tone="warning">{t('home.offlineHelp.restrictedTitle')}</AppText>
                  <AppText>{t('home.offlineHelp.restricted')}</AppText>
                </View>
              </ScrollView>
              {status === 'failed' ? (
                <AppText accessibilityRole="alert" variant="label" tone="danger">
                  {t('common.offlineNetworkUnavailableTitle')}
                </AppText>
              ) : null}
              <View className="flex-row gap-2">
                <Pressable
                  accessibilityRole="button"
                  className="min-h-12 shrink items-center justify-center rounded-control border border-line px-4 active:opacity-70"
                  disabled={syncing}
                  onPress={close}>
                  <AppText className="text-center" variant="label">{t('common.cancel')}</AppText>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ busy: syncing, disabled: syncing }}
                  className="min-h-12 flex-1 items-center justify-center rounded-control bg-brand px-3 py-2 active:opacity-75 disabled:opacity-70"
                  disabled={syncing}
                  onPress={() => void reconnect()}
                  testID="home-offline-reconnect-button">
                  <AppText className="text-center" variant="label" tone="onBrand">
                    {t(syncing ? 'common.syncing' : 'common.offlineUseSwitch')}
                  </AppText>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>
      ) : null}
    </>
  );
}

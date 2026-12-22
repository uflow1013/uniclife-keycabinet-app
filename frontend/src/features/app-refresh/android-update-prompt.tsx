import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { channel, runtimeVersion } from 'expo-updates';
import { Dialog } from 'heroui-native';
import { useEffect, useState } from 'react';
import { Linking, Platform, Pressable, View } from 'react-native';

import { getAndroidApkUpdate } from '@/api/android-release';
import { AppText } from '@/components/ui/app-text';
import { useTranslation } from '@/i18n';

const checkIntervalMs = 6 * 60 * 60 * 1_000;
const reminderDelayMs = 24 * 60 * 60 * 1_000;

export function AndroidUpdatePrompt() {
  const { locale, t } = useTranslation();
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const config = Constants.expoConfig?.extra?.androidApkUpdates;
  const repository = typeof config?.repository === 'string' ? config.repository : null;
  const downloadPage = typeof config?.downloadPage === 'string' && config.downloadPage.startsWith('https://')
    ? config.downloadPage
    : null;
  // The native runtime version matches the installed APK version under the appVersion policy.
  const storageKey = `uniclife.android-apk-update.next-check.${runtimeVersion}`;

  useEffect(() => {
    if (Platform.OS !== 'android' || channel !== 'production' || !runtimeVersion || !repository || !downloadPage) return;
    const installedVersion = runtimeVersion;
    let active = true;

    async function checkForUpdate(repo: string) {
      const nextCheck = await AsyncStorage.getItem(storageKey).catch(() => null);
      if (!active || Number(nextCheck) > Date.now()) return;

      const version = await getAndroidApkUpdate(repo, installedVersion);
      if (!active) return;
      if (version) {
        setAvailableVersion(version);
      } else {
        await AsyncStorage.setItem(storageKey, String(Date.now() + checkIntervalMs));
      }
    }

    // A release query cannot block app startup, including when GitHub is unreachable.
    void checkForUpdate(repository).catch(() => undefined);
    return () => { active = false; };
  }, [downloadPage, repository, storageKey]);

  function postpone() {
    setAvailableVersion(null);
    setOpenFailed(false);
    void AsyncStorage.setItem(storageKey, String(Date.now() + reminderDelayMs)).catch(() => undefined);
  }

  async function openDownloadPage() {
    if (!downloadPage || opening) return;
    setOpening(true);
    setOpenFailed(false);
    try {
      await Linking.openURL(locale.startsWith('zh-') ? `${downloadPage}zh-cn/` : downloadPage);
      postpone();
    } catch {
      setOpenFailed(true);
    } finally {
      setOpening(false);
    }
  }

  if (!availableVersion) return null;

  return (
    <Dialog isOpen onOpenChange={(isOpen) => { if (!isOpen && !opening) postpone(); }}>
      <Dialog.Portal unstable_accessibilityContainerViewIsModal>
        <Dialog.Overlay />
        <Dialog.Content className="w-full max-w-[430px] gap-4" isSwipeable={false}>
          <View className="gap-2">
            <Dialog.Title>{t('androidUpdate.title')}</Dialog.Title>
            <Dialog.Description>{t('androidUpdate.message', { version: availableVersion })}</Dialog.Description>
            {openFailed ? (
              <AppText accessibilityLiveRegion="polite" variant="body" tone="danger">
                {t('androidUpdate.openFailed')}
              </AppText>
            ) : null}
          </View>
          <View className="gap-2">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: opening, busy: opening }}
              className="min-h-12 items-center justify-center rounded-control bg-brand px-4 py-2 active:opacity-75 disabled:opacity-50"
              disabled={opening}
              onPress={() => void openDownloadPage()}>
              <AppText className="text-center" variant="label" tone="onBrand">{t('androidUpdate.download')}</AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              className="min-h-12 items-center justify-center rounded-control px-4 py-2 active:opacity-75"
              disabled={opening}
              onPress={postpone}>
              <AppText className="text-center" variant="label" tone="foreground">{t('androidUpdate.later')}</AppText>
            </Pressable>
          </View>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}

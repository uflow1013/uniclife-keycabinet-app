import { useRouter } from 'expo-router';
import * as Updates from 'expo-updates';
import { useSyncExternalStore } from 'react';
import { View } from 'react-native';

import { useApp } from '@/app-state';
import { AppIcon } from '@/components/ui/app-icon';
import { AppText } from '@/components/ui/app-text';
import { AccountPage, AccountSection } from '@/features/account/components/account-ui';
import { appVersion, buildVersion, hasUnfinishedChanges, useAppUpdates } from '@/features/app-refresh/app-updates';
import { AuthPrimaryButton } from '@/features/auth/components/auth-ui';
import { useTranslation } from '@/i18n';

export default function AppUpdatesRoute() {
  const router = useRouter();
  const { t, formatDateTime } = useTranslation();
  const { state, activity } = useApp();
  const { status, check, restart, lastChecked, history } = useAppUpdates();
  const activeAction = useSyncExternalStore(activity.subscribe, activity.isBusy, activity.isBusy);
  const pending = status === 'ready' || status === 'restartFailed';
  const busy = status === 'checking' || status === 'downloading' || status === 'restarting';
  const blocked = pending && (activeAction || hasUnfinishedChanges(state));
  const error = status === 'failed' || status === 'restartFailed';
  const unavailable = status === 'unavailable' || status === 'offline';
  const showStatus = !busy && status !== 'idle';

  return (
    <AccountPage
      backLabel={t('auth.common.back')}
      description={t('account.appSettingsTitle')}
      onBack={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/account')}
      title={t('ota.title')}>
      <View className="gap-5 rounded-control bg-surface p-5 shadow-card">
        <View className="flex-row items-center gap-4">
          <View className="h-12 w-12 items-center justify-center rounded-control bg-brand-soft">
            <AppIcon name={pending || status === 'current' ? 'check' : 'download'} size={24} tone="brand" />
          </View>
          <View className="flex-1 gap-1">
            <AppText accessibilityLabel={`${t('ota.version')} ${appVersion ?? ''}`} variant="title">{t('common.brandName')} {appVersion}</AppText>
            {buildVersion ? <AppText tone="muted" variant="caption">{t('ota.build')} {buildVersion}</AppText> : null}
          </View>
        </View>
        <View className="gap-2">
          {Updates.isEmergencyLaunch ? (
            <AppText accessibilityRole="alert" tone="warning">{t('ota.emergency')}</AppText>
          ) : null}
          {showStatus ? (
            <AppText accessibilityLiveRegion="polite" tone={error ? 'danger' : 'content'}>
              {t(`ota.${status}`)}
            </AppText>
          ) : null}
          {blocked ? <AppText tone="warning" variant="caption">{t('ota.busy')}</AppText> : null}
          {lastChecked ? (
            <AppText variant="caption" tone="muted">{t('ota.lastChecked')} · {formatDateTime(lastChecked)}</AppText>
          ) : null}
        </View>
        <AuthPrimaryButton
          busy={busy}
          busyLabel={busy ? t(`ota.${status}`) : ''}
          disabled={blocked || unavailable}
          label={t(pending ? 'ota.apply' : 'ota.check')}
          onPress={pending ? restart : check}
        />
        <AppText tone="muted" variant="caption">{t('ota.description')}</AppText>
      </View>
      {Updates.updateId && status !== 'unavailable' ? (
        <View className="gap-1 px-1">
          <AppText tone="muted" variant="caption">
            {t('ota.updateId')}{Updates.isEmbeddedLaunch ? ` · ${t('ota.embedded')}` : ''}
          </AppText>
          <AppText selectable variant="caption">{Updates.updateId}</AppText>
        </View>
      ) : null}
      {history.length > 1 ? (
        <AccountSection icon="history" title={t('ota.history')}>
          {history.map((entry) => (
            <View className="gap-1 px-3 py-2" key={`${entry.id}-${entry.startedAt}`}>
              <AppText variant="label">
                {entry.version}{entry.build ? ` (${entry.build})` : ''} · {entry.embedded ? t('ota.embedded') : entry.id.slice(-8)}
              </AppText>
              <AppText tone="muted" variant="caption">{formatDateTime(new Date(entry.startedAt))}</AppText>
            </View>
          ))}
        </AccountSection>
      ) : null}
    </AccountPage>
  );
}

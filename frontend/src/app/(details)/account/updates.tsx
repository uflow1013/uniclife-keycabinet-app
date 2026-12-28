import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Pressable, View } from 'react-native';

import { AppIcon } from '@/components/ui/app-icon';
import { AppText } from '@/components/ui/app-text';
import { AccountPage, AccountSection, FeedbackBanner } from '@/features/account/components/account-ui';
import { useAppUpdates } from '@/features/app-refresh/use-app-updates';
import { useTranslation } from '@/i18n';
import { useAppTheme } from '@/styles/theme';

function VersionField({ label, value }: { label: string; value: string }) {
  return (
    <View className="gap-1 px-3 py-2">
      <AppText variant="caption" tone="muted">{label}</AppText>
      <AppText selectable variant="label" tone="foreground">{value}</AppText>
    </View>
  );
}

export default function UpdatesRoute() {
  const router = useRouter();
  const { t, formatDateTime } = useTranslation();
  const { palette } = useAppTheme();
  const { current, status, busy, action, run, reason, percent, lastChecked } = useAppUpdates();
  const version = status === 'disabled' ? Constants.expoConfig?.version : current.runtimeVersion || Constants.expoConfig?.version;
  const updateId = current.isEmbeddedLaunch ? t('account.updates.embedded') : current.updateId;
  const failed = status === 'checkFailed' || status === 'downloadFailed' || status === 'restartFailed';
  const warning = failed || status === 'previousFailure';
  const done = status === 'ready' || status === 'latest';
  const buttonLabel = failed ? t('account.updates.retry')
    : action === 'restart' ? t('account.updates.restart')
    : action === 'download' ? t('account.updates.download')
    : t('account.updates.title');
  const statusLabel = t(`account.updates.${status}`);

  return (
    <AccountPage
      backLabel={t('auth.common.back')}
      description={t('account.updates.description')}
      onBack={() => router.back()}
      title={t('account.updates.title')}>
      {current.isEmergencyLaunch ? <FeedbackBanner message={t('account.updates.launchFailed')} tone="warning" /> : null}
      <AccountSection title={t('account.updates.current')} icon="info">
        {version ? <VersionField label={t('account.updates.appVersion')} value={version} /> : null}
        {status !== 'disabled' && updateId ? (
          <VersionField label={t('account.updates.updateId')} value={updateId} />
        ) : null}
        {status !== 'disabled' && current.createdAt && !current.isEmbeddedLaunch ? (
          <VersionField label={t('account.updates.publishedAt')} value={formatDateTime(current.createdAt)} />
        ) : null}
      </AccountSection>

      <AccountSection title={t('account.updates.status')} icon="download">
        <View className="gap-3 p-3">
          <View accessibilityLiveRegion="polite" className="flex-row items-center gap-2">
            {busy ? <ActivityIndicator color={palette.brand} /> : (
              <AppIcon
                name={warning ? 'error' : done ? 'check' : 'info'}
                tone={warning ? 'danger' : done ? 'success' : 'brand'}
                size={20}
              />
            )}
            <AppText className="flex-1" variant="label" tone={warning ? 'danger' : 'foreground'}>{statusLabel}</AppText>
            {percent !== undefined ? <AppText variant="label" tone="brand">{percent}%</AppText> : null}
          </View>
          {percent !== undefined ? (
            <View
              accessible
              accessibilityLabel={statusLabel}
              accessibilityRole="progressbar"
              accessibilityValue={{ min: 0, max: 100, now: percent }}
              className="h-2 overflow-hidden rounded-pill bg-brand-soft">
              <View className="h-full rounded-pill bg-brand" style={{ width: `${percent}%` }} />
            </View>
          ) : null}
          {failed ? (
            <AppText variant="body" tone="content">
              {status === 'restartFailed' ? t('account.updates.restartManually')
                : t(`account.updates.${reason.key}`, { code: reason.code })}
            </AppText>
          ) : null}
          {status === 'ready' ? <AppText>{t('account.updates.restartHint')}</AppText> : null}
          {lastChecked && status !== 'disabled' ? (
            <View className="flex-row flex-wrap justify-between gap-1">
              <AppText variant="caption" tone="muted">{t('account.updates.lastChecked')}</AppText>
              <AppText variant="caption" tone="muted">{formatDateTime(lastChecked)}</AppText>
            </View>
          ) : null}
          {!busy && status !== 'disabled' ? (
            <Pressable
              accessibilityRole="button"
              className="min-h-12 items-center justify-center rounded-control bg-brand px-4 py-3 active:opacity-75"
              onPress={() => void run()}
              testID="updates-action">
              <AppText className="text-center" variant="label" tone="onBrand">{buttonLabel}</AppText>
            </Pressable>
          ) : null}
        </View>
      </AccountSection>
    </AccountPage>
  );
}

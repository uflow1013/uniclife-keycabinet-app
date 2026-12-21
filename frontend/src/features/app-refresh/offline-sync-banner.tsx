import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { AppIcon } from '@/components/ui/app-icon';
import { AppText } from '@/components/ui/app-text';
import { usePrototypeDialog } from '@/features/cabinet-prototype/components/prototype-dialog';
import { InlineButton } from '@/features/cabinet-prototype/components/prototype-ui';
import { useApp } from '@/app-state';
import { useTranslation } from '@/i18n';

export function OfflineModeBadge() {
  const { actions, state } = useApp();
  const { t } = useTranslation();
  const dialog = usePrototypeDialog();
  const [switching, setSwitching] = useState(false);
  if (!state.offlineMode && !switching) return null;

  const label = t('common.offlineUseActive');
  const switchOnline = async () => {
    if (switching) return;
    setSwitching(true);
    try {
      await actions.setOfflineMode({ enabled: false });
    } catch {
      void dialog.present({
        title: t('common.offlineNetworkUnavailableTitle'),
        description: t('common.offlineNetworkUnavailable'),
        confirmLabel: t('common.done'),
      });
    } finally {
      setSwitching(false);
    }
  };

  return (
    <>
      <Pressable
        accessibilityLabel={switching ? t('common.syncing') : `${label}, ${t('common.offlineUseSwitch')}`}
        accessibilityRole="button"
        accessibilityState={{ busy: switching, disabled: switching }}
        className="min-h-11 max-w-full flex-row items-center gap-1.5 rounded-control px-2 active:opacity-70"
        disabled={switching}
        onPress={() => void switchOnline()}>
        <AppIcon name="offline" size={16} tone="muted" />
        <AppText className="shrink" variant="caption" tone="muted">
          {switching ? t('common.syncing') : label}
        </AppText>
      </Pressable>
      {dialog.dialog}
    </>
  );
}

export function OfflineSyncBanner() {
  const { state } = useApp();
  const { t } = useTranslation();
  if (state.offlineSyncStatus === 'blocked') {
    return (
      <AppText accessibilityRole="alert" accessibilityLiveRegion="polite" className="px-2" variant="caption" tone="warning">
        {t('common.offlineOutboxBlocked')}
      </AppText>
    );
  }
  if (state.offlineMode) return null;

  const isSyncing = state.offlineSyncStatus === 'syncing';
  const hasConflict = state.offlineConflictCount > 0;
  const pendingCount = state.offlinePendingCount;
  const showConnectionActions = !state.workspaceRefreshing && !state.online;
  const showSyncStatus = !state.workspaceRefreshing && (isSyncing || pendingCount > 0);

  if (!hasConflict && !showConnectionActions && !showSyncStatus) return null;

  return (
    <View className="gap-2">
      {hasConflict ? <OfflineConflictReview /> :
        showSyncStatus ? (
          <AppText accessibilityLiveRegion="polite" className="px-2" variant="caption" tone="muted">
            {isSyncing ? t('common.syncing') : t('common.syncPending', { count: pendingCount })}
          </AppText>
        ) : null}
      {showConnectionActions ? <OfflineConnectionActions /> : null}
    </View>
  );
}

function OfflineConnectionActions() {
  const { actions, selectors, state } = useApp();
  const { t } = useTranslation();
  const dialog = usePrototypeDialog();
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await actions.refreshIfStale();
    } catch {
      // The connection actions remain available while the network is unavailable.
    } finally {
      setRetrying(false);
    }
  };

  const enterOfflineUse = async () => {
    const cabinetAdminCounts = selectors.cabinetsForCurrentUser().map(
      (cabinet) => selectors.membersForCabinet(cabinet.id).length,
    );
    const singleAdminAvailable = cabinetAdminCounts.includes(1);
    const description = singleAdminAvailable
      ? t('common.offlineUseSingleAdminDescription')
      : t('common.offlineUseSharedDescription');
    const sharedReadOnly = singleAdminAvailable && cabinetAdminCounts.some((count) => count > 1);
    const confirmed = await dialog.present({
      title: t('common.offlineUseTitle'),
      description: sharedReadOnly ? `${description}\n\n${t('common.offlineSharedReadOnly')}` : description,
      confirmLabel: t('common.offlineUseAction'),
      cancelLabel: t('common.cancel'),
    });
    if (confirmed) await actions.setOfflineMode({ enabled: true });
  };

  return (
    <>
      <View className="flex-row flex-wrap items-center gap-x-3 px-2">
        <AppText className="mr-auto" variant="caption" tone="muted">
          {t(state.offlineSnapshotAt ? 'common.cachedData' : 'common.offlineBannerTitle')}
        </AppText>
        <InlineButton disabled={retrying} label={t(retrying ? 'common.loading' : 'common.syncRetry')} onPress={() => void retry()} />
        <InlineButton label={t('common.offlineUseAction')} onPress={() => void enterOfflineUse()} />
      </View>
      {dialog.dialog}
    </>
  );
}

function OfflineConflictReview() {
  const { actions, state } = useApp();
  const { t } = useTranslation();
  const dialog = usePrototypeDialog();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const unavailable = busy || state.offlineSyncStatus === 'syncing';
  const canRetry = state.online;
  const conflictCount = state.offlineConflictCount;
  const changeCount = state.offlinePendingCount + conflictCount;
  const title = t('common.syncConflict');
  const reviewLabel = t('common.syncResolve');

  const resolve = async (choice: 'retry' | 'discard') => {
    if (unavailable || (choice === 'retry' && !canRetry)) return;
    const discard = choice === 'discard';
    setBusy(true);
    try {
      const confirmed = await dialog.present({
        title: t('common.syncConflictTitle'),
        description: t(discard ? 'common.syncConflictDescription' : 'common.syncRetryConflictDescription'),
        confirmLabel: t(discard ? 'common.syncDiscard' : 'common.syncRetryConflict'),
        cancelLabel: t('common.cancel'),
        tone: discard ? 'danger' : undefined,
      });
      if (!confirmed) return;
      if (discard) await actions.discardOfflineConflicts();
      else await actions.retryOfflineConflicts();
    } catch {
      await dialog.present({ title, description: t('errors.requestFailed'), confirmLabel: t('common.done') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <View className="rounded-control border border-line bg-surface">
        <Pressable
          accessibilityLabel={`${title}, ${reviewLabel}`}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          className="min-h-11 flex-row items-center gap-2 px-3 py-2 active:opacity-70"
          onPress={() => setExpanded((current) => !current)}>
          <AppIcon name="error" size={16} tone="warning" />
          <AppText className="min-w-0 flex-1" variant="caption" tone="content">{title}</AppText>
          <AppText className="shrink" variant="caption" tone="brand">{reviewLabel}</AppText>
          <AppIcon name={expanded ? 'chevronDown' : 'chevronRight'} size={16} tone="muted" />
        </Pressable>
        {expanded ? (
          <View className="gap-1 border-t border-line px-3 pt-2">
            <AppText variant="caption" tone="content">{t('common.syncChanges', { count: changeCount })}</AppText>
            <AppText variant="caption" tone="muted">{t('common.syncConflictCount', { count: conflictCount })}</AppText>
            <View className="flex-row flex-wrap gap-x-3">
              <InlineButton disabled={unavailable || !canRetry} label={t('common.syncRetryConflict')} onPress={() => void resolve('retry')} />
              <InlineButton disabled={unavailable} label={t('common.syncUseServer')} onPress={() => void resolve('discard')} />
            </View>
          </View>
        ) : null}
      </View>
      {dialog.dialog}
    </>
  );
}

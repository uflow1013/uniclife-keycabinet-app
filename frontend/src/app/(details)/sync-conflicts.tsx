import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, ScrollView, View } from 'react-native';

import { useApp } from '@/app-state';
import type { ConflictResolution, OfflineConflict } from '@/app-state/offline-conflicts';
import { AppText } from '@/components/ui/app-text';
import { SafeAreaView } from '@/components/ui/safe-area-view';
import { ConflictCard, ConflictEditor } from '@/features/cabinet-prototype/components/sync-conflict-card';
import { ActionButton, InlineButton, ScreenHeader, StatePanel } from '@/features/cabinet-prototype/components/prototype-ui';
import { usePrototypeDialog } from '@/features/cabinet-prototype/components/prototype-dialog';
import { type TranslationKey, useTranslation } from '@/i18n';
import { useAppTheme } from '@/styles/theme';

function leave() {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)');
}

export default function SyncConflictsRoute() {
  const { state } = useApp();
  return <ConflictList key={state.currentUserId} />;
}

function ConflictList() {
  const { state, actions } = useApp();
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const dialog = usePrototypeDialog();
  const [items, setItems] = useState<OfflineConflict[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ id: string; label: TranslationKey }>();
  const locked = useRef(false);
  const offline = !state.online || state.offlineMode;

  useEffect(() => {
    if (busy) return;
    let active = true;
    void actions.listOfflineConflicts().then(
      (list) => {
        if (!active) return;
        setItems(list);
        setLoadFailed(false);
      },
      () => { if (active) setLoadFailed(true); },
    );
    return () => { active = false; };
  }, [actions, state.offlineConflictCount, state.offlineSyncStatus, busy, revision]);

  const resolve = async (item: OfflineConflict, resolution: ConflictResolution) => {
    if (locked.current) return;
    locked.current = true;
    Keyboard.dismiss();
    try {
      if (resolution.type === 'discard' && !await dialog.present({
        title: t('conflicts.discardTitle'),
        description: t('conflicts.discardBody', { count: item.dependentCount + 1 }),
        confirmLabel: t('common.syncDiscard'),
        cancelLabel: t('common.cancel'),
        tone: 'danger',
      })) return;

      if (resolution.type === 'move') {
        const target = state.slots.find((s) => s.id === resolution.slotId && s.cabinetId === item.operation.cabinetId);
        if (!target || target.keyId || item.operation.type !== 'add_key') {
          setOutcome({ id: item.operation.id, label: 'conflicts.stale' });
          return;
        }
        if (!await dialog.present({
          title: t('key.addToSlot', { number: target.position }),
          description: [item.cabinetName, item.operation.input.name].filter(Boolean).join(' · '),
          confirmLabel: t('key.addAction'),
          cancelLabel: t('common.cancel'),
        })) return;
      }
      if (resolution.type === 'keep' && !await dialog.present({
        title: t('conflicts.keep'),
        description: t('conflicts.keepBody'),
        confirmLabel: t('common.confirm'),
        cancelLabel: t('common.cancel'),
      })) return;

      setBusy(true);
      setOutcome(undefined);
      const result = await actions.resolveOfflineConflict(item.operation.id, resolution);
      if (result === 'pending' || result === 'resolved') {
        setItems((list) => list?.filter(({ operation }) => operation.id !== item.operation.id));
      }
      const labels = {
        resolved: resolution.type === 'discard' ? 'conflicts.discarded' : 'common.syncSuccess',
        pending: 'common.syncPending',
        stale: 'conflicts.stale',
        conflict: 'conflicts.remains',
      } as const;
      setOutcome({ id: item.operation.id, label: labels[result] });
      setEditing(undefined);
      setRevision((n) => n + 1);
    } catch {
      setOutcome({ id: item.operation.id, label: 'conflicts.failed' });
    } finally {
      setBusy(false);
      locked.current = false;
    }
  };

  // A slow submission may finish or become a conflict again while this page is open.
  let feedback = outcome?.label;
  if (feedback === 'common.syncPending') {
    if (items?.some(({ operation }) => operation.id === outcome?.id)) feedback = 'conflicts.remains';
    else if (!state.offlinePendingCount && items?.length === state.offlineConflictCount) feedback = 'common.syncSuccess';
  }
  const failed = feedback === 'conflicts.failed' || feedback === 'conflicts.remains' || feedback === 'conflicts.stale';
  const message = feedback === 'common.syncPending'
    ? state.offlinePendingCount ? t('common.syncPending', { count: state.offlinePendingCount }) : t('common.syncing')
    : feedback && t(feedback);
  const selected = items?.find(({ operation }) => operation.id === editing);
  if (selected && !loadFailed) {
    return (
      <ConflictEditor
        item={selected}
        busy={busy}
        offline={offline}
        feedback={feedback}
        onClose={busy ? leave : () => { setEditing(undefined); setOutcome(undefined); }}
        onSubmit={(input) => void resolve(selected, input)}
      />
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background">
      <View className="mx-auto w-full max-w-content gap-3 border-b border-line px-screen py-3">
        <ScreenHeader
          onBack={leave}
          title={t('common.syncResolve')}
          subtitle={items?.length ? t('common.syncConflictCount', { count: items.length }) : undefined}
          action={items?.length ? <InlineButton label={t('conflicts.later')} onPress={leave} /> : undefined}
        />
        {busy ? (
          <View className="flex-row items-center gap-2">
            <ActivityIndicator color={palette.brand} />
            <AppText accessibilityLiveRegion="polite" className="flex-1" variant="label" tone="brand">{t('conflicts.working')}</AppText>
          </View>
        ) : message && items?.length && !loadFailed ? (
          <AppText accessibilityLiveRegion="polite" variant="label" tone={failed ? 'danger' : 'brand'}>
            {feedback === 'common.syncSuccess' ? t('conflicts.synced') : message}
          </AppText>
        ) : null}
      </View>
      <ScrollView
        className="flex-1"
        contentContainerClassName="mx-auto w-full max-w-content gap-section p-screen"
        contentInsetAdjustmentBehavior="never">
        {loadFailed ? (
          <StatePanel
            icon="error" title={t('common.syncConflictTitle')} description={t('conflicts.failed')}
            action={<ActionButton label={t('common.retry')} onPress={() => { setLoadFailed(false); setRevision((n) => n + 1); }} />}
          />
        ) : !items ? (
          <ActivityIndicator accessibilityLabel={t('common.loading')} color={palette.brand} />
        ) : !items.length ? (
          <StatePanel
            icon={failed ? 'error' : state.offlinePendingCount || feedback === 'common.syncPending' ? 'history' : 'check'}
            title={message ?? t('conflicts.empty')}
            description={state.offlinePendingCount && feedback !== 'common.syncPending'
              ? t('common.syncPending', { count: state.offlinePendingCount })
              : t(feedback ? 'conflicts.empty' : 'common.syncSuccess')}
            action={<ActionButton label={t('common.done')} onPress={leave} />}
          />
        ) : (
          <>
            {offline ? <AppText tone="warning">{t('conflicts.offline')}</AppText> : null}
            {items.map((item) => (
              <ConflictCard
                key={item.operation.id}
                item={item}
                busy={busy}
                offline={offline}
                onEdit={() => { setEditing(item.operation.id); setOutcome(undefined); }}
                onResolve={(input) => void resolve(item, input)}
              />
            ))}
          </>
        )}
      </ScrollView>
      {dialog.dialog}
    </SafeAreaView>
  );
}

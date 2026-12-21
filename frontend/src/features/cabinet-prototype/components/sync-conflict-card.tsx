import { useState } from 'react';
import { ScrollView, View } from 'react-native';

import { useApp } from '@/app-state';
import type { ConflictResolution, OfflineConflict } from '@/app-state/offline-conflicts';
import { AppText } from '@/components/ui/app-text';
import { DateTimeField } from '@/components/ui/date-time-field';
import { type TranslationKey, useTranslation } from '@/i18n';

import { KeyFormLayout } from './key-form-layout';
import { ActionButton, FormField, InlineButton, ScreenHeader, SectionCard, SectionTitle } from './prototype-ui';

const operationLabels = {
  checkout: 'loan.checkOutAction', return: 'loan.returnAction', add_key: 'key.addKey',
  update_key: 'activity.kind.keyUpdated', delete_key: 'key.deleteAction',
  rename_cabinet: 'cabinet.renameAction', delete_cabinet_keys: 'cabinet.clearKeysAction',
  delete_cabinet: 'cabinet.deleteCabinetSectionTitle',
} satisfies Record<OfflineConflict['operation']['type'], TranslationKey>;

const reasons: Record<string, TranslationKey> = {
  LOAN_TIME_OVERLAP: 'conflicts.overlap',
  LOAN_TIME_INVALID: 'conflicts.invalid',
  EXPECTED_RETURN_INVALID: 'loan.dueAfterCheckout',
  KEY_NOT_AVAILABLE: 'loan.unavailableDescription',
  SLOT_OCCUPIED: 'conflicts.occupied',
  KEY_BORROWED: 'key.deleteBlockedDescription',
  ACTIVE_LOANS_BLOCK_CLEAR: 'key.deleteBlockedDescription',
  ACTIVE_LOANS_BLOCK_DELETE: 'key.deleteBlockedDescription',
  MEMBERSHIP_REQUIRED: 'conflicts.forbidden',
  SUPER_ADMIN_REQUIRED: 'conflicts.forbidden',
  PERMISSION_DENIED: 'conflicts.forbidden',
  EDIT_CONFLICT: 'conflicts.changed',
  VERSION_CONFLICT: 'conflicts.changed',
};

const retryable = new Set([
  'KEY_NOT_AVAILABLE', 'KEY_BORROWED', 'ACTIVE_LOANS_BLOCK_CLEAR', 'ACTIVE_LOANS_BLOCK_DELETE',
]);

type ItemProps = {
  item: OfflineConflict;
  offline: boolean;
};

function EditFields({ name, note, cabinet }: { name?: string; note?: string; cabinet?: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {name !== undefined && <AppText selectable>{t(cabinet ? 'cabinet.cabinetNameLabel' : 'key.nameLabel')} · {name}</AppText>}
      {note !== undefined && <AppText selectable>{t('key.noteLabel')} · {note || t('loan.notProvided')}</AppText>}
    </>
  );
}

function RecordDetails({ item }: Pick<ItemProps, 'item'>) {
  const { state } = useApp();
  const { t, formatDateTime } = useTranslation();
  const { operation, server, returnedAt } = item;
  const keyName = item.keyName ?? (operation.type === 'add_key' ? operation.input.name : undefined);
  const operator = state.users.find((user) => user.id === server?.operatorId);
  const local = operation.type === 'checkout' ? operation.input.checkedOutAt
    : operation.type === 'return' ? operation.input.returnedAt : undefined;
  const time = (value: string) => formatDateTime(value, { timeStyle: 'medium' });
  const row = (date: string, times: string) => (
    <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <AppText selectable variant="caption" tone="muted">{formatDateTime(date, { dateStyle: 'medium' })}</AppText>
      <AppText selectable className="tabular-nums" tone="foreground">{times}</AppText>
    </View>
  );
  const timeRange = (start: string, end?: string) => {
    if (end && new Date(start).toDateString() !== new Date(end).toDateString()) {
      return <>{row(start, `${t('activity.checkOut')} · ${time(start)}`)}{row(end, `${t('activity.return')} · ${time(end)}`)}</>;
    }
    return row(start, `${time(start)} – ${end ? time(end) : t('loan.activeTitle')}`);
  };
  const localTime = local ?? operation.createdAt;

  return (
    <>
      <SectionTitle
        title={keyName ?? item.cabinetName ?? t(operationLabels[operation.type])}
        description={[keyName && item.cabinetName, t(operationLabels[operation.type])].filter(Boolean).join(' · ')}
      />
      <View className="rounded-control bg-warning-soft p-3">
        <AppText selectable variant="label" tone="foreground">
          {t(reasons[operation.conflictCode ?? ''] ?? 'conflicts.unverified')}
        </AppText>
      </View>
      <View className="gap-1">
        <AppText variant="label" tone="brand">
          {t('conflicts.local')}{operation.type === 'checkout' && ` · ${t('loan.borrowedBy', { name: operation.input.borrowerName })}`}
        </AppText>
        {operation.type === 'checkout' ? timeRange(localTime, returnedAt) : row(localTime, time(localTime))}
        {operation.type === 'update_key' && (
          <EditFields
            name={operation.input.name !== operation.baseFields?.name ? operation.input.name : undefined}
            note={operation.input.note !== operation.baseFields?.note ? operation.input.note : undefined}
          />
        )}
        {operation.type === 'rename_cabinet' && <EditFields cabinet name={operation.input.name} />}
      </View>
      {server ? (
        <View className="gap-1 border-t border-line pt-3">
          <AppText variant="label" tone="foreground">
            {t('conflicts.cloud')}{operator && ` · ${t('activity.operator', { name: operator.displayName })}`}
          </AppText>
          {timeRange(server.checkedOutAt, server.returnedAt)}
        </View>
      ) : null}
    </>
  );
}

export function ConflictCard({ item, busy, offline, onEdit, onResolve }: ItemProps & {
  busy: boolean;
  onEdit: () => void;
  onResolve: (resolution: ConflictResolution) => void;
}) {
  const { t } = useTranslation();
  const { state } = useApp();
  const [choosingSlot, setChoosingSlot] = useState(false);
  const { operation } = item;
  const code = operation.conflictCode ?? '';
  const cabinet = state.cabinets.find((c) => c.id === operation.cabinetId);
  const slot = code === 'SLOT_OCCUPIED' && operation.type === 'add_key'
    ? state.slots.find((s) => s.cabinetId === operation.cabinetId && s.id === operation.input.slotId)
    : undefined;
  const occupant = slot?.keyId ? state.keys.find((k) => k.id === slot.keyId && k.cabinetId === slot.cabinetId) : undefined;
  const freeSlots = slot?.keyId && !offline
    ? state.slots.filter((s) => s.cabinetId === slot.cabinetId && !s.keyId).sort((a, b) => a.position - b.position)
    : [];
  const edited = code === 'EDIT_CONFLICT' && operation.type === 'update_key'
    ? state.keys.find((k) => k.cabinetId === operation.cabinetId && k.id === operation.keyId)
    : undefined;
  const rename = code === 'EDIT_CONFLICT' && operation.type === 'rename_cabinet';
  const canRetry = retryable.has(code) || slot?.keyId === null ||
    (code === 'LOAN_TIME_OVERLAP' && item.server && !item.server.returnedAt);
  const editable = operation.type === 'checkout' &&
    ['LOAN_TIME_OVERLAP', 'LOAN_TIME_INVALID', 'EXPECTED_RETURN_INVALID', 'KEY_NOT_AVAILABLE'].includes(code);

  return (
    <SectionCard>
      <RecordDetails item={item} />
      {slot && (
        <View className="gap-1 border-t border-line pt-3">
          <AppText variant="label" tone="foreground">{t('conflicts.cloud')} · {t('key.slotNumber', { number: slot.position })}</AppText>
          <AppText selectable>{slot.keyId ? occupant?.name ?? t('key.unknown') : t('key.emptySlot')}</AppText>
        </View>
      )}
      {slot?.keyId && !offline && (freeSlots.length ? (
        <>
          <ActionButton
            disabled={busy} label={t(choosingSlot ? 'common.cancel' : 'conflicts.chooseSlot')}
            onPress={() => setChoosingSlot((open) => !open)}
          />
          {choosingSlot && (
            <ScrollView horizontal contentContainerClassName="gap-2">
              {freeSlots.map((s) => (
                <ActionButton
                  key={s.id} compact disabled={busy} label={t('key.slotNumber', { number: s.position })}
                  onPress={() => onResolve({ type: 'move', slotId: s.id })}
                />
              ))}
            </ScrollView>
          )}
        </>
      ) : <AppText tone="muted">{t('conflicts.noSlot')}</AppText>)}
      {cabinet && (rename || edited) && (
        <>
          <View className="gap-1 border-t border-line pt-3">
            <AppText variant="label" tone="foreground">{t('conflicts.cloud')}</AppText>
            <EditFields cabinet={rename} name={rename ? cabinet.name : edited?.name} note={edited?.note} />
          </View>
          {!offline && typeof cabinet.version === 'number' && (
            <ActionButton
              disabled={busy} label={t('conflicts.keep')}
              onPress={() => onResolve({ type: 'keep', expectedVersion: cabinet.version })}
            />
          )}
        </>
      )}
      {editable && <ActionButton disabled={busy || offline} label={t('conflicts.edit')} onPress={onEdit} />}
      {canRetry && (
        <ActionButton disabled={busy || offline} label={t('common.syncRetryConflict')} onPress={() => onResolve({ type: 'retry' })} />
      )}
      <ActionButton
        disabled={busy} tone="neutral" label={t('conflicts.discard')}
        onPress={() => onResolve({ type: 'discard', expectedDependentCount: item.dependentCount })}
      />
    </SectionCard>
  );
}

export function ConflictEditor({ item, offline, busy, feedback, onClose, onSubmit }: ItemProps & {
  busy: boolean;
  feedback?: TranslationKey;
  onClose: () => void;
  onSubmit: (resolution: ConflictResolution) => void;
}) {
  const { t } = useTranslation();
  const { operation } = item;
  const initial = operation.type === 'checkout' ? operation.input.checkedOutAt ?? operation.createdAt : operation.createdAt;
  const [checkedOutAt, setCheckedOutAt] = useState(initial);
  const [returnedAt, setReturnedAt] = useState(item.returnedAt);
  const [reason, setReason] = useState(operation.type === 'checkout' ? operation.correction?.reason ?? '' : '');
  const [error, setError] = useState<TranslationKey>();

  const submit = () => {
    if (busy || offline) return;
    if (Date.parse(checkedOutAt) === Date.parse(initial) && returnedAt === item.returnedAt) return setError('conflicts.unchanged');
    if (returnedAt && Date.parse(checkedOutAt) > Date.parse(returnedAt)) return setError('conflicts.invalid');
    if (operation.type === 'checkout' && operation.input.expectedReturnAt &&
      Date.parse(checkedOutAt) >= Date.parse(operation.input.expectedReturnAt)) return setError('loan.dueAfterCheckout');
    if (!reason.trim() || reason.trim().length > 200) return setError('conflicts.reasonHint');
    onSubmit({ type: 'correct', checkedOutAt, returnedAt, reason: reason.trim() });
  };

  return (
    <KeyFormLayout icon="checkOut" label={t(busy ? 'conflicts.working' : 'conflicts.confirm')} onSubmit={submit} busy={busy || offline} offlineActionsBlocked={false}>
      <View className="mx-auto w-full max-w-content gap-2 px-screen py-3">
        <ScreenHeader
          title={t('conflicts.edit')} onBack={onClose}
          action={<InlineButton label={t(busy ? 'conflicts.later' : 'common.cancel')} onPress={onClose} />}
        />
      </View>
      <ScrollView
        className="flex-1"
        contentContainerClassName="mx-auto w-full max-w-content gap-section p-screen"
        contentInsetAdjustmentBehavior="never"
        pointerEvents={busy ? 'none' : 'auto'}
        keyboardShouldPersistTaps="handled">
        <SectionCard><RecordDetails item={item} /></SectionCard>
        <SectionCard>
          <DateTimeField label={t('loan.checkedOutAt')} value={checkedOutAt} onChange={(value) => { setCheckedOutAt(value); setError(undefined); }} />
          {returnedAt && (
            <DateTimeField label={t('conflicts.returnedAt')} value={returnedAt} onChange={(value) => { setReturnedAt(value); setError(undefined); }} />
          )}
          <FormField
            label={t('conflicts.reason')} value={reason} placeholder={t('conflicts.reasonHint')}
            onChangeText={(value) => { setReason(value); setError(undefined); }}
          />
        </SectionCard>
      </ScrollView>
      {offline || error || feedback ? (
        <AppText accessibilityLiveRegion="polite" className="px-screen py-2" variant="label" tone="danger">
          {t(offline ? 'conflicts.offline' : error ?? feedback ?? 'conflicts.failed')}
        </AppText>
      ) : null}
    </KeyFormLayout>
  );
}

import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from '@/components/ui/safe-area-view';

import { useAppRefreshControl } from '@/components/ui/app-refresh-control';
import { SwipeSegmentPager } from '@/components/ui/swipe-segment-pager';
import { CabinetActivity, CabinetInviteCard, CabinetKeys, CabinetSettings } from '@/features/cabinet-prototype/components/cabinet-sections';
import { useAppRefresh } from '@/features/app-refresh/use-app-refresh';
import { HomeSpotlightGuide, SpotlightRect } from '@/features/home/components/home-spotlight-guide';
import { GUIDE_PREVIEW_CABINET_ID } from '@/features/home/home-guide';
import { useSpotlightTarget } from '@/features/home/use-spotlight-target';
import { ActionButton, Notice, ScreenHeader, SegmentControl, StatePanel } from '@/features/cabinet-prototype/components/prototype-ui';
import { usePrototypeApp } from '@/features/cabinet-prototype/use-prototype-app';
import { TranslationKey, useTranslation } from '@/i18n';

const trKey = (key: string) => key as TranslationKey;
type CabinetSegment = 'keys' | 'activity' | 'settings';

export default function CabinetDetailRoute() {
  const params = useLocalSearchParams<{ cabinetId: string; guide?: string }>();
  const cabinetId = Array.isArray(params.cabinetId) ? params.cabinetId[0] : params.cabinetId;
  const { t } = useTranslation();
  const app = usePrototypeApp();
  const { onRefresh, refreshing } = useAppRefresh();
  const refreshControl = useAppRefreshControl({ onRefresh, refreshing });
  const [segment, setSegment] = useState<CabinetSegment>('keys');
  const [guideRect, setGuideRect] = useState<SpotlightRect>();
  const [guideVisible, setGuideVisible] = useState(params.guide === 'register-key' || params.guide === 'invite-admin');
  const spotlightTarget = useSpotlightTarget(guideVisible ? setGuideRect : undefined);
  const preview = params.guide === 'invite-admin' && cabinetId === GUIDE_PREVIEW_CABINET_ID;
  const cabinet = app.cabinets.find((candidate) => candidate.id === cabinetId);
  const guideSlot = app.slots.find((slot) => slot.cabinetId === cabinetId && !slot.keyId);
  const showRegistration = guideVisible && params.guide === 'register-key' && segment === 'keys' && !!guideSlot;
  const activeSegment = guideVisible && !showRegistration ? 'settings' : segment;

  const closeGuide = () => {
    setGuideVisible(false);
    if (preview) {
      router.back();
      return;
    }
    setSegment(activeSegment);
    router.setParams({ guide: undefined });
  };
  const goBackInGuide = () => {
    if (!showRegistration && params.guide === 'register-key' && guideSlot) {
      setGuideRect(undefined);
      setSegment('keys');
      return;
    }
    setGuideVisible(false);
    router.dismissTo({
      pathname: '/(tabs)',
      params: { guideStep: params.guide === 'invite-admin' ? 'add-cabinet' : 'manage-cabinet' },
    });
  };

  if (app.isLoading) {
    return (
      <SafeAreaView className="flex-1 bg-background">
        <ScrollView
          alwaysBounceVertical
          className="flex-1"
          contentContainerClassName="mx-auto w-full max-w-content gap-section px-screen pb-screen pt-screen"
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={refreshControl}
          showsVerticalScrollIndicator={false}>
          <ScreenHeader onBack={() => router.back()} title={t(trKey('cabinet.loadingTitle'))} />
          <StatePanel description={t(trKey('cabinet.loadingDescription'))} loading title={t(trKey('cabinet.loadingTitle'))} />
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (!cabinet && !preview) {
    return (
      <SafeAreaView className="flex-1 bg-background">
        <ScrollView
          alwaysBounceVertical
          className="flex-1"
          contentContainerClassName="mx-auto w-full max-w-content gap-section px-screen pb-screen pt-screen"
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={refreshControl}
          showsVerticalScrollIndicator={false}>
          <ScreenHeader onBack={() => router.back()} title={t(trKey('cabinet.notFoundTitle'))} />
          <StatePanel
            action={<ActionButton label={t(trKey('cabinet.backToList'))} onPress={() => router.replace('/(tabs)')} tone="neutral" />}
            description={t(trKey('cabinet.notFoundDescription'))}
            icon="cabinet"
            title={t(trKey('cabinet.notFoundTitle'))}
          />
        </ScrollView>
      </SafeAreaView>
    );
  }

  const segments = (['keys', 'activity', 'settings'] as const).map((value) => ({
    value,
    label: t(trKey(`cabinet.segment.${value}`)),
  }));
  const pages = cabinet && !preview ? [
    {
      value: 'keys',
      content: (
        <CabinetKeys
          app={app}
          cabinet={cabinet}
          onRefresh={onRefresh}
          spotlightTarget={spotlightTarget}
          refreshing={refreshing}
          spotlightSlotId={showRegistration ? guideSlot?.id : undefined}
        />
      ),
    },
    {
      value: 'activity',
      content: (
        <CabinetActivity
          app={app}
          cabinet={cabinet}
          onRefresh={onRefresh}
          refreshing={refreshing}
        />
      ),
    },
    {
      value: 'settings',
      content: (
        <CabinetSettings
          app={app}
          cabinet={cabinet}
          spotlightTarget={spotlightTarget}
          onRefresh={onRefresh}
          refreshing={refreshing}
        />
      ),
    },
  ] as const : [];

  return (
    <SafeAreaView className="flex-1 bg-background" edges={['top', 'left', 'right']}>
      <View className="border-b border-line bg-background">
        <View className="mx-auto w-full max-w-content px-screen py-3">
        <View className="gap-3">
          <ScreenHeader
            onBack={() => router.back()}
            subtitle={cabinet?.location}
            title={cabinet?.name ?? t('home.guideDemoCabinet')}
          />
          {app.sessionExpired ? <Notice description={t(trKey('cabinet.sessionExpiredDescription'))} title={t(trKey('cabinet.sessionExpiredTitle'))} tone="danger" /> : null}

          <SegmentControl items={segments} onChange={setSegment} value={activeSegment} />
        </View>
        </View>
      </View>

      <View
        className="mx-auto min-w-0 w-full max-w-content flex-1"
        onLayout={spotlightTarget?.measure}
        pointerEvents={guideVisible ? 'none' : 'auto'}>
        {preview ? (
          <View className="px-screen py-screen">
            <CabinetInviteCard spotlightTarget={spotlightTarget} />
          </View>
        ) : guideVisible ? (
          pages.find((page) => page.value === activeSegment)?.content
        ) : (
          <SwipeSegmentPager
            onChange={setSegment}
            pages={pages}
            testID="cabinet-swipe-pager"
            value={segment}
          />
        )}
      </View>

      <HomeSpotlightGuide
        onBack={goBackInGuide}
        onClose={closeGuide}
        onNext={() => {
          if (!showRegistration) return closeGuide();
          setGuideRect(undefined);
          setSegment('settings');
        }}
        rect={guideRect}
        onShow={spotlightTarget?.measure}
        step={showRegistration ? 2 : 3}
        visible={guideVisible}
      />
    </SafeAreaView>
  );
}

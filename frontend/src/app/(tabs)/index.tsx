import { Href, router, useLocalSearchParams } from 'expo-router';
import { Dialog } from 'heroui-native/dialog';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, LayoutChangeEvent, Pressable, ScrollView, type ScrollViewInstance, useWindowDimensions, View, type ViewInstance } from 'react-native';

import { Cabinet, ProductSku, useApp } from '@/app-state';
import { AppIcon } from '@/components/ui/app-icon';
import { useAppRefreshControl } from '@/components/ui/app-refresh-control';
import { AppText } from '@/components/ui/app-text';
import { ProductImage } from '@/components/ui/product-image';
import { SafeAreaView } from '@/components/ui/safe-area-view';
import { UserAvatar } from '@/features/account/components/account-ui';
import { useAppRefresh } from '@/features/app-refresh/use-app-refresh';
import { OfflineModeBadge, OfflineSyncBanner } from '@/features/app-refresh/offline-sync-banner';
import { GUIDE_PREVIEW_CABINET_ID, shouldAutomaticallyPromptHomeGuide } from '@/features/home/home-guide';
import { HomeSpotlightGuide, SpotlightRect } from '@/features/home/components/home-spotlight-guide';
import { OfflineHelpButton } from '@/features/home/components/offline-help-button';
import { selectCabinetManuals } from '@/features/manuals/select-cabinet-manuals';
import { useNotifications } from '@/features/notifications/notifications-provider';
import { useTranslation } from '@/i18n';
import { useAppTheme } from '@/styles/theme';

export default function HomeRoute() {
  const params = useLocalSearchParams<{ guideStep?: string }>();
  const { t } = useTranslation();
  const { actions, currentUser, selectors, state } = useApp();
  const { palette } = useAppTheme();
  const { unreadCount } = useNotifications();
  const { onRefresh, refreshing } = useAppRefresh();
  const canPullToRefresh = state.online && !state.offlineMode && !state.workspaceRefreshing;
  // Keep the gesture and use the Home header for progress.
  const refreshControl = useAppRefreshControl({
    onRefresh: canPullToRefresh ? onRefresh : undefined,
    refreshing: false,
  });
  const showRefreshProgress = !state.offlineMode &&
    (state.workspaceRefreshing || (state.online && refreshing));
  const cabinets = selectors.cabinetsForCurrentUser();
  const manuals = selectCabinetManuals(cabinets, selectors.skuById);
  const { width, fontScale } = useWindowDimensions();
  // Keep the offline label readable beside the 44-point buttons, including the optional manual.
  const separateOfflineBadge = state.offlineMode && (width < (manuals.length ? 368 : 344) || fontScale > 1.2);
  const compactHeader = state.offlineMode && !separateOfflineBadge;
  const borrowedKeys = selectors.borrowedKeys();
  const workspaceUnavailable = !state.offlineSnapshotAt && (state.workspaceRefreshing || !state.online);
  const [guideConfirmationVisible, setGuideConfirmationVisible] = useState(false);
  const [guideStep, setGuideStep] = useState(0);
  const [guideVisible, setGuideVisible] = useState(false);
  const [spotlightRect, setSpotlightRect] = useState<SpotlightRect>();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const activeLoansGuideRef = useRef<ViewInstance>(null);
  const cabinetsGuideRef = useRef<ViewInstance>(null);
  const addCabinetGuideRef = useRef<ViewInstance>(null);
  const sectionY = useRef<number[]>([]);
  const guideRequest = useRef(0);
  const guideFrame = useRef<number | undefined>(undefined);
  const automaticGuideUserId = useRef<string | undefined>(undefined);
  const overdueCount = borrowedKeys.filter((key) => {
    const loan = state.loans.find((candidate) => candidate.keyId === key.id && candidate.status === 'active');
    return Boolean(loan?.expectedReturnAt && Date.parse(loan.expectedReturnAt) < Date.parse(state.now));
  }).length;

  const prepareGuideStep = useCallback((step: number) => {
    const request = ++guideRequest.current;
    if (guideFrame.current !== undefined) cancelAnimationFrame(guideFrame.current);
    setGuideVisible(false);
    setSpotlightRect(undefined);
    setGuideStep(step);
    const targetOffset = step === 1 ? 260 : step === 2 ? 320 : 12;
    const targetY = step === 2
      ? (sectionY.current[1] ?? 0) + (sectionY.current[2] ?? 0)
      : sectionY.current[step] ?? 0;
    scrollRef.current?.scrollTo({ animated: false, y: Math.max(0, targetY - targetOffset) });

    let attempts = 0;
    const measureWhenReady = () => {
      guideFrame.current = requestAnimationFrame(() => {
        if (request !== guideRequest.current) return;
        const target = step === 0
          ? activeLoansGuideRef.current
          : step === 1
            ? cabinetsGuideRef.current
            : addCabinetGuideRef.current;
        if (!target) {
          if (attempts++ < 4) measureWhenReady();
          return;
        }
        target.measureInWindow((x, y, width, height) => {
          if (request !== guideRequest.current) return;
          if (width <= 0 || height <= 0) {
            if (attempts++ < 4) measureWhenReady();
            return;
          }
          setSpotlightRect({ x, y, width, height });
          setGuideVisible(true);
        });
      });
    };
    guideFrame.current = requestAnimationFrame(measureWhenReady);
  }, []);
  const acknowledgeAutomaticGuidePrompt = useCallback(() => {
    if (!currentUser || currentUser.homeGuidePromptedAt !== null) return;
    void actions.markHomeGuidePrompted().catch(() => undefined);
  }, [actions, currentUser]);
  const setGuideConfirmationOpen = (visible: boolean) => {
    setGuideConfirmationVisible(visible);
    if (!visible) acknowledgeAutomaticGuidePrompt();
  };
  const startGuide = () => {
    setGuideConfirmationVisible(false);
    acknowledgeAutomaticGuidePrompt();
    prepareGuideStep(0);
  };
  const closeGuide = () => {
    guideRequest.current += 1;
    if (guideFrame.current !== undefined) cancelAnimationFrame(guideFrame.current);
    setGuideVisible(false);
    setSpotlightRect(undefined);
  };
  useEffect(() => {
    if (params.guideStep !== 'manage-cabinet' && params.guideStep !== 'add-cabinet') return;
    const frame = requestAnimationFrame(() => {
      prepareGuideStep(params.guideStep === 'add-cabinet' ? 2 : 1);
      router.setParams({ guideStep: undefined });
    });
    return () => cancelAnimationFrame(frame);
  }, [params.guideStep, prepareGuideStep]);
  useEffect(() => {
    if (
      workspaceUnavailable ||
      !shouldAutomaticallyPromptHomeGuide(currentUser, automaticGuideUserId.current)
    ) return;
    if (!currentUser) return;
    automaticGuideUserId.current = currentUser.id;
    const frame = requestAnimationFrame(() => setGuideConfirmationVisible(true));
    return () => cancelAnimationFrame(frame);
  }, [currentUser, workspaceUnavailable]);
  useEffect(() => () => {
    guideRequest.current += 1;
    if (guideFrame.current !== undefined) cancelAnimationFrame(guideFrame.current);
  }, []);
  const openCabinetGuide = () => {
    const cabinet = cabinets.find((candidate) =>
      state.slots.some((slot) => slot.cabinetId === candidate.id && !slot.keyId),
    );
    if (!cabinet) {
      prepareGuideStep(2);
      return;
    }
    closeGuide();
    router.push({
      pathname: '/cabinets/[cabinetId]',
      params: { cabinetId: cabinet.id, guide: 'register-key' },
    } as Href);
  };
  const handleActiveLoansLayout = useCallback((event: LayoutChangeEvent) => {
    sectionY.current[0] = event.nativeEvent.layout.y;
  }, []);
  const handleCabinetsLayout = useCallback((event: LayoutChangeEvent) => {
    sectionY.current[1] = event.nativeEvent.layout.y;
  }, []);
  const handleAddCabinetLayout = useCallback((event: LayoutChangeEvent) => {
    sectionY.current[2] = event.nativeEvent.layout.y;
  }, []);
  return (
    <SafeAreaView className="flex-1 bg-background" edges={['top', 'left', 'right']}>
      <View className="bg-background">
        <View className={`mx-auto w-full max-w-content py-3 ${compactHeader && manuals.length ? 'px-2' : 'px-screen'}`}>
          <View className={`flex-row items-center ${compactHeader ? 'gap-1' : 'gap-3'}`}>
            <Pressable
              accessibilityLabel={t('navigation.account')}
              accessibilityRole="button"
              className="h-12 w-12 items-center justify-center rounded-pill active:opacity-75"
              onPress={() => router.push('/(tabs)/account' as Href)}
              testID="home-account-avatar-button">
              {currentUser ? (
                <UserAvatar
                  accessibilityLabel={t('account.avatarAccessibilityLabel', { name: currentUser.displayName })}
                  avatarUri={currentUser.avatarUri}
                  displayName={currentUser.displayName}
                  size="compact"
                />
              ) : (
                <View className="h-12 w-12 items-center justify-center rounded-pill bg-brand">
                  <AppIcon name="person" size={22} tone="onBrand" />
                </View>
              )}
            </Pressable>
            <View className="min-w-0 flex-1 items-center justify-center">
              {!separateOfflineBadge ? <OfflineModeBadge /> : null}
              {showRefreshProgress ? (
                <ActivityIndicator
                  accessible
                  accessibilityLabel={t('common.loading')}
                  accessibilityRole="progressbar"
                  className="scale-75"
                  color={palette.muted}
                  size="small"
                  testID="home-refresh-progress"
                />
              ) : null}
            </View>
            <View className={`flex-row items-center justify-end ${state.offlineMode ? 'gap-1' : 'gap-2'}`}>
              {manuals.length ? (
                <Pressable
                  accessibilityLabel={t('manuals.title')}
                  accessibilityRole="button"
                  className="h-11 w-11 items-center justify-center rounded-pill bg-brand-soft active:opacity-70"
                  onPress={() => router.push('/(details)/manuals' as Href)}
                  testID="home-manuals-button">
                  <AppIcon name="manual" size={22} tone="brand" />
                </Pressable>
              ) : null}
              {state.offlineMode ? <OfflineHelpButton /> : null}
              <Pressable
                accessibilityLabel={t('home.userGuide')}
                accessibilityRole="button"
                className="h-11 w-11 items-center justify-center rounded-pill bg-brand-soft active:opacity-70"
                onPress={() => setGuideConfirmationVisible(true)}
                testID="home-guide-button">
                <AppIcon name="guide" size={22} tone="brand" />
              </Pressable>
              <Pressable
                accessibilityLabel={t('notifications.title')}
                accessibilityRole="button"
                className="h-11 w-11 items-center justify-center rounded-pill bg-brand-soft active:opacity-70"
                onPress={() => router.push('/(details)/notifications' as Href)}
                testID="home-notifications-button">
                <AppIcon name="notification" size={22} tone="brand" />
                {unreadCount ? (
                  <View className="absolute right-0.5 top-0.5 min-h-4 min-w-4 items-center justify-center rounded-pill border-2 border-background bg-danger px-0.5">
                    <AppText className="text-[9px] leading-[11px]" tone="onBrand">{Math.min(unreadCount, 9)}</AppText>
                  </View>
                ) : null}
              </Pressable>
            </View>
          </View>
          {separateOfflineBadge ? (
            <View className="items-center">
              <OfflineModeBadge />
            </View>
          ) : null}
        </View>
      </View>

      <ScrollView
        alwaysBounceVertical
        className="min-w-0 flex-1"
        contentContainerClassName="mx-auto w-full max-w-content gap-6 px-screen pb-screen pt-screen"
        contentContainerStyle={{ flexGrow: 1 }}
        ref={scrollRef}
        refreshControl={refreshControl}
        showsVerticalScrollIndicator={false}>
        <OfflineSyncBanner />
        {!workspaceUnavailable ? (
          <View className="gap-3" collapsable={false} onLayout={handleActiveLoansLayout} ref={activeLoansGuideRef}>
            <AppText className="px-1" variant="title" tone="foreground">{t('home.activeLoansTitle')}</AppText>
            <Pressable
              accessibilityRole="button"
              className="gap-4 rounded-card border border-line bg-surface p-5 shadow-card active:opacity-75"
              onPress={() => router.push('/(details)/loans' as Href)}
              testID="home-borrowed-summary">
              <View className="flex-row items-center gap-4">
                <View className="h-14 w-14 items-center justify-center rounded-pill bg-warning-soft">
                  <AppIcon name="key" size={27} tone="warning" />
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                  <View className="flex-row flex-wrap items-baseline gap-x-2">
                    <AppText variant="metric" tone="foreground">{borrowedKeys.length}</AppText>
                    <AppText className="max-w-full" variant="label" tone="foreground">{t('home.borrowedCountLabel')}</AppText>
                  </View>
                  <AppText variant="caption" tone={overdueCount ? 'danger' : 'muted'}>{t('home.overdueCountLabel', { count: overdueCount })}</AppText>
                </View>
                <View
                  className="min-h-11 flex-row items-center justify-center gap-2 rounded-control bg-brand px-4"
                  testID="home-return-borrowed-key">
                  <AppIcon name="return" size={19} tone="onBrand" />
                  <AppText variant="label" tone="onBrand">{t('home.returnBorrowedKey')}</AppText>
                </View>
              </View>
            </Pressable>
          </View>
        ) : null}

        <View className="gap-3" collapsable={false} onLayout={handleCabinetsLayout} ref={cabinetsGuideRef}>
          <AppText className="px-1" variant="title" tone="foreground">
            {t('home.cabinetsTitle')}
          </AppText>
          {cabinets.length ? cabinets.map((cabinet) => (
            <CabinetCard cabinet={cabinet} key={cabinet.id} sku={selectors.skuById(cabinet.skuId)} />
          )) : !workspaceUnavailable ? (
            <View className="items-center gap-3 rounded-card border border-dashed border-line bg-surface px-6 py-8">
              <AppIcon name="cabinet" size={28} tone="brand" />
              <AppText className="text-center" variant="label" tone="muted">{t('home.noCabinetsDescription')}</AppText>
            </View>
          ) : null}
          <Pressable
            accessibilityLabel={t('home.addCabinet')}
            accessibilityRole="button"
            className="min-h-[50px] flex-row items-center justify-center gap-2 rounded-control border border-brand bg-brand-soft px-4 active:opacity-75"
            collapsable={false}
            onLayout={handleAddCabinetLayout}
            onPress={() => router.push('/(details)/scan' as Href)}
            ref={addCabinetGuideRef}
            testID="home-add-cabinet">
            <AppIcon name="scan" size={21} tone="brand" />
            <AppText variant="label" tone="brand">{t('home.addCabinet')}</AppText>
          </Pressable>
        </View>

      </ScrollView>

      <Dialog isOpen={guideConfirmationVisible} onOpenChange={setGuideConfirmationOpen}>
        <Dialog.Portal unstable_accessibilityContainerViewIsModal>
          <Dialog.Overlay />
          <Dialog.Content className="w-full max-w-[430px] gap-4" isSwipeable={false} testID="home-guide-prompt-modal">
            <View className="items-center gap-4 py-2">
              <View className="h-16 w-16 items-center justify-center rounded-pill bg-brand-soft">
                <AppIcon name="guide" size={31} tone="brand" />
              </View>
              <View className="items-center gap-2">
                <Dialog.Title className="text-center">{t('home.guidePromptTitle')}</Dialog.Title>
                <Dialog.Description className="text-center">{t('home.guidePromptDescription')}</Dialog.Description>
              </View>
            </View>
            <View className="flex-row gap-3">
            <Pressable
              accessibilityRole="button"
              className="min-h-12 flex-1 items-center justify-center rounded-control border border-line bg-surface px-4 active:opacity-70"
              onPress={() => setGuideConfirmationOpen(false)}>
              <AppText variant="label" tone="foreground">{t('home.guideLater')}</AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              className="min-h-12 flex-1 flex-row items-center justify-center gap-2 rounded-control bg-brand px-4 active:opacity-75"
              onPress={startGuide}>
              <AppIcon name="guide" size={19} tone="onBrand" />
              <AppText variant="label" tone="onBrand">{t('home.guideStart')}</AppText>
            </Pressable>
            </View>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>

      <HomeSpotlightGuide
        description={guideStep === 2 ? t('home.guideNoCabinetDescription') : undefined}
        onBack={() => prepareGuideStep(guideStep - 1)}
        onClose={closeGuide}
        onNext={() => {
          if (guideStep === 1) {
            openCabinetGuide();
          } else if (guideStep === 2) {
            closeGuide();
            router.push({
              pathname: '/cabinets/[cabinetId]',
              params: { cabinetId: cabinets[0]?.id ?? GUIDE_PREVIEW_CABINET_ID, guide: 'invite-admin' },
            } as Href);
          } else {
            prepareGuideStep(guideStep + 1);
          }
        }}
        placement={guideStep === 1 ? 'top' : 'auto'}
        rect={spotlightRect}
        step={guideStep}
        title={guideStep === 2 ? t('home.guideNoCabinetTitle') : undefined}
        visible={guideVisible}
      />
    </SafeAreaView>
  );
}

function CabinetCard({ cabinet, sku }: { cabinet: Cabinet; sku?: ProductSku }) {
  const { t } = useTranslation();
  const { selectors } = useApp();
  const metrics = selectors.cabinetMetrics(cabinet.id);
  return (
    <Pressable className="flex-row items-center gap-4 rounded-card border border-line bg-surface p-3" onPress={() => router.push({ pathname: '/cabinets/[cabinetId]', params: { cabinetId: cabinet.id } } as Href)}>
      <View className="h-[88px] w-[88px] items-center justify-center rounded-[18px] bg-background">
        <ProductImage accessibilityLabel={sku?.name ?? cabinet.name} assetKey={sku?.imageAsset} imagePath={sku?.imagePath} variant="thumbnail" />
      </View>
      <View className="min-w-0 flex-1 gap-1.5">
        <AppText variant="title" tone="foreground">{cabinet.name}</AppText>
        <AppText numberOfLines={1} variant="caption" tone="muted">{cabinet.location}</AppText>
        <AppText variant="caption" tone="content">{t('common.cabinetMeta', { slots: metrics.capacity, overdue: metrics.overdue })}</AppText>
      </View>
      <AppIcon name="chevronRight" size={23} tone="muted" />
    </Pressable>
  );
}

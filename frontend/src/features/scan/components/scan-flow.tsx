import { cabinetQrPayloadSchema } from '@uniclife/shared';
import { CameraView, scanFromURLAsync } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { useIsFocused, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from '@/components/ui/safe-area-view';

import { QrResolution, useApp } from '@/app-state';
import { isApiError, isNetworkApiError } from '@/api/client';
import { AppText } from '@/components/ui/app-text';
import { Pill } from '@/components/ui/pill';
import { ProductImage } from '@/components/ui/product-image';
import {
  ActionButton,
  FormField,
  Notice,
  ScreenHeader,
  SectionCard,
  StatePanel,
} from '@/features/cabinet-prototype/components/prototype-ui';
import { useTranslation } from '@/i18n';
import { useCameraAccess } from '@/features/scan/use-camera-access';
import {
  getScanModeMismatch,
  ScanMode,
  ScanModeMismatch,
  selectDetectedQrCode,
} from '@/features/scan/scan-mode';

export type { ScanMode } from '@/features/scan/scan-mode';

type ScanErrorKind =
  | 'invalid'
  | 'offline'
  | 'session'
  | 'forbidden'
  | 'generic'
  | 'imagePermission'
  | 'imageQrNotFound'
  | 'imageReadFailed'
  | ScanModeMismatch;

function ProductDatum({
  className = '',
  label,
  value,
}: {
  className?: string;
  label: string;
  value: string;
}) {
  return (
    <View
      className={`min-w-0 gap-1 rounded-control bg-background px-controlX py-controlY ${className}`}>
      <AppText variant="caption" tone="muted">
        {label}
      </AppText>
      <AppText numberOfLines={2} variant="label" tone="foreground">
        {value}
      </AppText>
    </View>
  );
}

function ScannerPreview({
  active,
  instruction,
  onCode,
  onMountError,
}: {
  active: boolean;
  instruction: string;
  onCode: (code: string) => void;
  onMountError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!active || ready) return undefined;
    const timeout = setTimeout(() => onMountError('camera-ready-timeout'), 4_000);
    return () => clearTimeout(timeout);
  }, [active, onMountError, ready]);

  return (
    <View className="aspect-[4/5] w-full overflow-hidden rounded-card border border-line bg-foreground shadow-card">
      <CameraView
        active={active}
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        facing="back"
        onBarcodeScanned={active ? ({ data }) => onCode(data) : undefined}
        onCameraReady={() => setReady(true)}
        onMountError={({ message }) => onMountError(message)}
        style={StyleSheet.absoluteFill}
        testID="product-qr-camera"
      />

      <View
        accessibilityElementsHidden
        className="absolute inset-0 items-center justify-center bg-foreground/25 px-screen"
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none">
        <View className="aspect-square w-3/4 rounded-card border-2 border-on-brand" />
        <View className="absolute inset-x-screen bottom-screen items-center gap-1 rounded-control bg-foreground/70 px-controlX py-controlY">
          <AppText className="text-center" variant="label" tone="onBrand">
            {instruction}
          </AppText>
          <AppText className="text-center" variant="caption" tone="onBrand">
            {ready ? t('scan.scanning') : t('common.loading')}
          </AppText>
        </View>
      </View>
    </View>
  );
}

function ProductConfirmation({
  alreadyBound,
  onNameChange,
  resolution,
  cabinetName,
}: {
  alreadyBound: boolean;
  onNameChange: (value: string) => void;
  resolution: QrResolution;
  cabinetName: string;
}) {
  const { t } = useTranslation();
  const initializing = resolution.kind === 'initialize';

  return (
    <View className="gap-section">
      <SectionCard>
        <View className="items-center rounded-card bg-background py-2">
          <ProductImage
            accessibilityLabel={resolution.sku.name}
            assetKey={resolution.sku.imageAsset}
            imagePath={resolution.sku.imagePath}
            variant="scan"
          />
        </View>
        <View className="flex-row items-start gap-4">
          <View className="min-w-0 flex-1 gap-1">
            <AppText variant="title" tone="foreground">
              {resolution.sku.name}
            </AppText>
            <AppText variant="caption" tone="muted">
              {initializing ? t('cabinetScan.newCabinet') : resolution.cabinet.name}
            </AppText>
            {!alreadyBound ? (
              <View className="self-start pt-1">
                <Pill tone={initializing ? 'blue' : 'purple'}>
                  {initializing ? t('scan.modeOwner') : t('scan.modeMember')}
                </Pill>
              </View>
            ) : null}
          </View>
        </View>

        <View className="flex-row gap-2">
          <ProductDatum className="flex-1" label={t('scan.sku')} value={resolution.sku.sku} />
          <ProductDatum
            className="flex-1"
            label={t('scan.model')}
            value={resolution.sku.model}
          />
        </View>
        <ProductDatum label={t('scan.color')} value={resolution.sku.color} />
        {initializing ? (
          <FormField
            label={t('scan.cabinetName')}
            onChangeText={onNameChange}
            placeholder={t('scan.cabinetNamePlaceholder')}
            value={cabinetName}
          />
        ) : null}

        <View className="self-start">
          <Pill tone="green">
            {t('scan.capacity', { count: resolution.sku.capacity })}
          </Pill>
        </View>
      </SectionCard>

      {alreadyBound ? (
        <Notice
          description={t('scan.alreadyBoundDescription')}
          title={t('scan.alreadyBoundTitle')}
          tone="success"
        />
      ) : null}
      {initializing ? (
        <Notice
          description={t('cabinetScan.initializeWarningDescription')}
          title={t('cabinetScan.initializeWarningTitle')}
          tone="warning"
        />
      ) : null}
    </View>
  );
}

function ProductConfirmationActions({
  alreadyBound,
  binding,
  onConfirm,
  onOpen,
  onReset,
  resolution,
}: {
  alreadyBound: boolean;
  binding: boolean;
  onConfirm: () => void;
  onOpen: () => void;
  onReset: () => void;
  resolution: QrResolution;
}) {
  const { t } = useTranslation();

  return (
    <SafeAreaView className="border-t border-line bg-background" edges={['bottom']}>
      <View
        className="mx-auto w-full max-w-content flex-row items-stretch gap-3 px-screen py-3"
        testID="scan-confirmation-actions">
        <View className="min-w-0 flex-[7]">
          <ActionButton
            className="flex-1"
            disabled={binding}
            icon={alreadyBound ? 'arrowForward' : 'shield'}
            label={
              alreadyBound
                ? t('scan.openCabinet')
                : binding
                  ? t('scan.binding')
                  : resolution.kind === 'initialize'
                    ? t('cabinetScan.initializeAction')
                    : t('cabinetScan.joinAction')
            }
            onPress={alreadyBound ? onOpen : onConfirm}
          />
        </View>
        <View className="min-w-0 flex-[3]">
          <ActionButton
            className="flex-1"
            compact
            disabled={binding}
            label={t('scan.scanAnother')}
            onPress={onReset}
            tone="neutral"
          />
        </View>
      </View>
    </SafeAreaView>
  );
}

export function ScanFlow({ mode, sample = false }: { mode: ScanMode; sample?: boolean }) {
  const router = useRouter();
  const isFocused = useIsFocused();
  const { active: cameraActive, generation: cameraGeneration, permission, requestPermission } = useCameraAccess();
  const { actions, currentUser, state } = useApp();
  const { t } = useTranslation();
  const sessionUnavailable =
    state.sessionStatus !== 'authenticated' || currentUser === null;
  const [cameraAvailable, setCameraAvailable] = useState<boolean | null>(() =>
    Platform.OS === 'web' ? null : true,
  );
  const [cameraError, setCameraError] = useState<{ generation: number; message: string } | null>(null);
  const cameraMountError = cameraError?.generation === cameraGeneration ? cameraError.message : null;
  const setCameraMountError = useCallback((message: string | null) => {
    setCameraError(message ? { generation: cameraGeneration, message } : null);
  }, [cameraGeneration]);
  const [resolution, setResolution] = useState<QrResolution | null>(null);
  const [errorKind, setErrorKind] = useState<ScanErrorKind | null>(null);
  const [resolving, setResolving] = useState(false);
  const [binding, setBinding] = useState(false);
  const [readingImage, setReadingImage] = useState(false);
  const [cabinetName, setCabinetName] = useState('');
  const [scannedCode, setScannedCode] = useState('');
  const scanLockRef = useRef(false);
  const systemScannerSubscriptionRef = useRef<ReturnType<typeof CameraView.onModernBarcodeScanned> | undefined>(undefined);
  const systemScannerLaunchingRef = useRef(false);
  const systemScannerPresentedRef = useRef(false);
  const autoSystemScannerGenerationRef = useRef<number | null>(null);
  const requestSequenceRef = useRef(0);
  const actionRequestIdRef = useRef('');
  const prefersSystemScanner =
    Platform.OS === 'ios' && CameraView.isModernBarcodeScannerAvailable;

  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;

    let active = true;
    void CameraView.isAvailableAsync()
      .then((available) => {
        if (active) {
          setCameraAvailable(available);
        }
      })
      .catch(() => {
        if (active) {
          setCameraAvailable(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => () => {
    systemScannerSubscriptionRef.current?.remove();
    systemScannerSubscriptionRef.current = undefined;
    if (Platform.OS === 'ios' && systemScannerPresentedRef.current) {
      systemScannerPresentedRef.current = false;
      void CameraView.dismissScanner().catch(() => undefined);
    }
  }, []);

  const demoCode = useMemo(() => {
    return state.qrs.find((qr) => qr.status === 'active')?.code;
  }, [state.qrs]);
  const alreadyBound = resolution?.kind === 'join' && resolution.alreadyMember;

  const openCabinet = useCallback(
    (cabinetId: string) => {
      router.push({
        pathname: '/cabinets/[cabinetId]',
        params: { cabinetId },
      } as never);
    },
    [router],
  );

  const resetScanner = useCallback(() => {
    scanLockRef.current = false;
    autoSystemScannerGenerationRef.current = null;
    setResolution(null);
    setCameraMountError(null);
    setErrorKind(null);
    setResolving(false);
    setBinding(false);
    setReadingImage(false);
    setCabinetName('');
    setScannedCode('');
    actionRequestIdRef.current = '';
  }, [setCameraMountError]);

  const recoverScanner = useCallback(() => {
    // A timed-out write may already have succeeded on the server. Keep its
    // confirmation and request ID so retrying remains idempotent.
    if (resolution) setErrorKind(null);
    else resetScanner();
  }, [resetScanner, resolution]);

  const wasOnline = useRef(state.online);
  useEffect(() => {
    const recovered = !wasOnline.current && state.online;
    if (recovered && errorKind === 'offline' && !binding && !resolving) {
      recoverScanner();
    }
    if (!binding && !resolving) wasOnline.current = state.online;
  }, [binding, errorKind, recoverScanner, resolving, state.online]);

  const classifyError = useCallback((error: unknown): ScanErrorKind => {
    if (!isApiError(error)) {
      return 'generic';
    }
    if (isNetworkApiError(error)) {
      return 'offline';
    }
    if (error.status === 401 || error.code === 'SESSION_EXPIRED' || error.code === 'SESSION_REQUIRED') {
      return 'session';
    }
    if (error.status === 403) {
      return 'forbidden';
    }
    if (
      error.code === 'QR_NOT_FOUND' ||
      error.code === 'QR_DISABLED' ||
      error.code === 'SKU_NOT_FOUND' ||
      error.code === 'CABINET_NOT_FOUND' ||
      error.code === 'JOIN_INVITATION_NOT_FOUND' ||
      error.code === 'JOIN_INVITATION_REVOKED' ||
      error.code === 'JOIN_INVITATION_USED' ||
      error.code === 'JOIN_INVITATION_EXPIRED' ||
      error.code === 'JOIN_INVITATION_INVALID'
    ) {
      return 'invalid';
    }
    return 'generic';
  }, []);

  const retryNetwork = async () => {
    try {
      if (state.offlineMode) {
        await actions.setOfflineMode({ enabled: false });
      } else {
        await actions.refreshIfStale();
      }
      recoverScanner();
    } catch (error) {
      setErrorKind(classifyError(error));
    }
  };

  const resolveCode = useCallback(
    async (code: string) => {
      if (scanLockRef.current || resolving || binding) {
        return;
      }
      scanLockRef.current = true;
      setErrorKind(null);

      const parsedCode = cabinetQrPayloadSchema.safeParse(code);
      if (!parsedCode.success) {
        setErrorKind('invalid');
        return;
      }
      const normalizedCode = parsedCode.data;
      const modeMismatch = getScanModeMismatch(mode, normalizedCode);
      if (modeMismatch) {
        setErrorKind(modeMismatch);
        return;
      }

      setResolving(true);

      try {
        const nextResolution = await actions.resolveQr({ code: normalizedCode });
        requestSequenceRef.current += 1;
        actionRequestIdRef.current = `scan-${Date.now()}-${requestSequenceRef.current}`;
        setScannedCode(normalizedCode);
        setResolution(nextResolution);
        setCabinetName(
          nextResolution.kind === 'initialize'
            ? `Uniclife ${nextResolution.sku.capacity} Position Key Cabinet`
            : '',
        );
      } catch (error) {
        setErrorKind(
          isApiError(error) && error.status === 400 && error.code === 'VALIDATION_ERROR'
            ? 'invalid'
            : classifyError(error),
        );
      } finally {
        setResolving(false);
      }
    },
    [actions, binding, classifyError, mode, resolving],
  );

  const launchSystemScanner = useCallback(async () => {
    if (Platform.OS === 'web' || resolving || binding || systemScannerLaunchingRef.current) return;
    if (!CameraView.isModernBarcodeScannerAvailable) {
      setCameraMountError('system-scanner-unavailable');
      return;
    }
    scanLockRef.current = false;
    setErrorKind(null);
    setCameraMountError(null);

    systemScannerSubscriptionRef.current?.remove();
    systemScannerLaunchingRef.current = true;
    try {
      systemScannerSubscriptionRef.current = CameraView.onModernBarcodeScanned(({ data }) => {
        systemScannerSubscriptionRef.current?.remove();
        systemScannerSubscriptionRef.current = undefined;
        systemScannerPresentedRef.current = false;
        void CameraView.dismissScanner().catch(() => undefined);
        void resolveCode(data);
      });
      await CameraView.launchScanner({ barcodeTypes: ['qr'] });
      systemScannerPresentedRef.current = Platform.OS === 'ios';
    } catch {
      systemScannerSubscriptionRef.current?.remove();
      systemScannerSubscriptionRef.current = undefined;
      setCameraMountError('system-scanner');
    } finally {
      systemScannerLaunchingRef.current = false;
    }
  }, [binding, resolveCode, resolving, setCameraMountError]);

  useEffect(() => {
    if (
      !prefersSystemScanner ||
      !isFocused ||
      !cameraActive ||
      !permission?.granted ||
      !state.hydrated ||
      !state.online ||
      sessionUnavailable ||
      resolution ||
      resolving ||
      binding ||
      errorKind ||
      cameraMountError ||
      autoSystemScannerGenerationRef.current === cameraGeneration
    ) {
      return undefined;
    }

    autoSystemScannerGenerationRef.current = cameraGeneration;
    void launchSystemScanner();
    return undefined;
  }, [
    binding,
    cameraActive,
    cameraGeneration,
    cameraMountError,
    errorKind,
    isFocused,
    launchSystemScanner,
    permission?.granted,
    prefersSystemScanner,
    resolution,
    resolving,
    sessionUnavailable,
    state.hydrated,
    state.online,
  ]);

  const selectQrImage = useCallback(async () => {
    if (resolving || binding || readingImage) return;

    scanLockRef.current = true;
    setErrorKind(null);
    setCameraMountError(null);
    setReadingImage(true);

    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setErrorKind('imagePermission');
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        allowsEditing: false,
        mediaTypes: ['images'],
        quality: 1,
      });
      const imageUri = result.canceled ? undefined : result.assets[0]?.uri;

      if (result.canceled) {
        scanLockRef.current = false;
        return;
      }
      if (!imageUri) {
        setErrorKind('imageReadFailed');
        return;
      }

      const detectedCodes = await scanFromURLAsync(imageUri, ['qr']);
      const code = selectDetectedQrCode(detectedCodes.map((result) => result.data));
      if (!code) {
        setErrorKind('imageQrNotFound');
        return;
      }

      scanLockRef.current = false;
      await resolveCode(code);
    } catch {
      setErrorKind('imageReadFailed');
    } finally {
      setReadingImage(false);
    }
  }, [binding, readingImage, resolveCode, resolving, setCameraMountError]);

  const confirmQrAction = useCallback(async () => {
    if (
      !resolution ||
      !scannedCode ||
      binding ||
      (resolution.kind === 'initialize' && !cabinetName.trim())
    ) {
      return;
    }
    setBinding(true);
    setErrorKind(null);

    try {
      if (resolution.kind === 'initialize') {
        await actions.initializeCabinet({
          name: cabinetName.trim(),
          productQrCode: resolution.qr.code,
          requestId: actionRequestIdRef.current,
        });
      } else {
        await actions.joinCabinet({
          joinQrCode: scannedCode,
          requestId: actionRequestIdRef.current,
        });
      }
      router.replace('/(tabs)');
    } catch (error) {
      setErrorKind(classifyError(error));
    } finally {
      setBinding(false);
    }
  }, [actions, binding, cabinetName, classifyError, resolution, router, scannedCode]);

  useEffect(() => {
    if (!sample || !demoCode || !state.hydrated || !state.online || sessionUnavailable || resolution || resolving || binding) {
      return;
    }
    const timer = setTimeout(() => void resolveCode(demoCode), 0);
    return () => clearTimeout(timer);
  }, [binding, demoCode, resolution, resolveCode, resolving, sample, sessionUnavailable, state.hydrated, state.online]);

  let mainContent;
  if (!state.hydrated) {
    mainContent = (
      <StatePanel
        description={t('scan.cameraPurpose')}
        loading
        title={t('common.loading')}
      />
    );
  } else if (sessionUnavailable || errorKind === 'session') {
    mainContent = (
      <StatePanel
        description={t('scan.sessionExpiredDescription')}
        icon="error"
        title={t('scan.sessionExpiredTitle')}
      />
    );
  } else if ((!state.online && !errorKind) || errorKind === 'offline') {
    mainContent = (
      <StatePanel
        action={
          <ActionButton
            label={t(state.offlineMode ? 'common.offlineUseSwitch' : 'common.retry')}
            onPress={() => void retryNetwork()}
          />
        }
        description={t('scan.offlineDescription')}
        icon="error"
        title={t('scan.offlineTitle')}
      />
    );
  } else if (errorKind) {
    let title = t('scan.title');
    let description = t('scan.actionFailed');

    if (errorKind === 'forbidden') {
      description = t('errors.forbidden');
    } else if (errorKind === 'productQrInJoinMode') {
      title = t('scan.productQrInJoinTitle');
      description = t('scan.productQrInJoinDescription');
    } else if (errorKind === 'joinQrInInitializeMode') {
      title = t('scan.joinQrInInitializeTitle');
      description = t('scan.joinQrInInitializeDescription');
    } else if (errorKind === 'imagePermission') {
      title = t('scan.imagePermissionTitle');
      description = t('scan.imagePermissionDescription');
    } else if (errorKind === 'imageQrNotFound') {
      title = t('scan.imageQrNotFoundTitle');
      description = t('scan.imageQrNotFoundDescription');
    } else if (errorKind === 'imageReadFailed') {
      title = t('scan.imageReadFailedTitle');
      description = t('scan.imageReadFailedDescription');
    } else if (errorKind === 'invalid') {
      title = t('scan.invalidTitle');
      description = t('scan.invalidDescription');
    }

    mainContent = (
      <StatePanel
        action={
          errorKind === 'imagePermission' ? (
            <View className="w-full gap-3 pt-2">
              <ActionButton
                icon="settings"
                label={t('scan.openSettings')}
                onPress={() => void Linking.openSettings()}
              />
              <ActionButton
                label={t('common.retry')}
                onPress={resetScanner}
                tone="neutral"
              />
            </View>
          ) : (
            <ActionButton
              icon={errorKind === 'imageQrNotFound' ? 'photo' : 'scan'}
              label={t('common.retry')}
              onPress={
                errorKind === 'generic' || errorKind === 'forbidden'
                  ? recoverScanner
                  : resetScanner
              }
              tone="neutral"
            />
          )
        }
        description={description}
        icon="error"
        title={title}
      />
    );
  } else if (resolution) {
    mainContent = (
      <ProductConfirmation
        alreadyBound={alreadyBound}
        onNameChange={setCabinetName}
        resolution={resolution}
        cabinetName={cabinetName}
      />
    );
  } else if (resolving) {
    mainContent = (
      <StatePanel
        description={t('scan.scanning')}
        loading
        title={t('common.loading')}
      />
    );
  } else if (!permission || cameraAvailable === null) {
    mainContent = (
      <StatePanel
        description={t('scan.cameraPurpose')}
        loading
        title={t('common.loading')}
      />
    );
  } else if (!cameraAvailable || cameraMountError) {
    mainContent = (
      <StatePanel
        action={Platform.OS === 'web' ? (
          <ActionButton icon="scan" label={t('common.retry')} onPress={resetScanner} tone="neutral" />
        ) : (
          <View className="w-full gap-3 pt-2">
            <ActionButton icon="scan" label={t('scan.systemScanner')} onPress={() => void launchSystemScanner()} />
            <ActionButton label={t('common.retry')} onPress={resetScanner} tone="neutral" />
          </View>
        )}
        description={cameraMountError ? t('scan.cameraMountError') : t('scan.cameraUnavailableDescription')}
        icon="scan"
        title={t('scan.cameraUnavailableTitle')}
      />
    );
  } else if (!permission.granted) {
    mainContent = (
      <StatePanel
        action={permission.canAskAgain ? (
            <ActionButton
              icon="scan"
              label={t('scan.requestPermission')}
              onPress={() => void requestPermission().catch(() => setCameraMountError('permission-request'))}
            />
          ) : (
            <ActionButton
              icon="settings"
              label={t('scan.openSettings')}
              onPress={() => void Linking.openSettings()}
              tone="neutral"
            />
          )}
        description={
          permission.canAskAgain ? t('scan.permissionDescription') : t('scan.permissionDenied')
        }
        icon="scan"
        title={t('scan.permissionTitle')}
      />
    );
  } else if (!isFocused || !cameraActive) {
    mainContent = null;
  } else if (prefersSystemScanner) {
    mainContent = (
      <StatePanel
        action={
          <ActionButton
            icon="scan"
            label={t('scan.systemScanner')}
            onPress={() => void launchSystemScanner()}
          />
        }
        description={t('scan.systemScannerDescription')}
        icon="scan"
        title={t('scan.systemScannerTitle')}
      />
    );
  } else {
    mainContent = (
      <ScannerPreview
        key={cameraGeneration}
        active={isFocused && !resolving && !binding}
        instruction={
          mode === 'initialize'
            ? t('scan.initializeAlignCode')
            : mode === 'join'
              ? t('scan.joinAlignCode')
              : t('scan.alignCode')
        }
        onCode={(code) => void resolveCode(code)}
        onMountError={setCameraMountError}
      />
    );
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      className="flex-1 bg-background">
      <SafeAreaView className="flex-1 bg-background" edges={['top', 'left', 'right']}>
        <View className="bg-background">
          <View className="mx-auto w-full max-w-content gap-2 px-screen py-3">
            <ScreenHeader onBack={() => router.back()} title={t('scan.title')} />
            {state.hydrated && state.online && !sessionUnavailable && !resolution && !errorKind ? (
              <AppText variant="caption" tone="muted">{t('scan.networkRequired')}</AppText>
            ) : null}
          </View>
        </View>

        <ScrollView
          className="min-w-0 flex-1"
          contentContainerClassName="mx-auto w-full max-w-content gap-section px-screen pb-screen pt-screen"
          contentInsetAdjustmentBehavior="never"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          testID="scan-content">
          {mainContent}
          {state.hydrated &&
          state.online &&
          !sessionUnavailable &&
          !resolution &&
          !resolving &&
          !binding &&
          !errorKind ? (
            <ActionButton
              disabled={readingImage}
              icon="photo"
              label={readingImage ? t('scan.readingImage') : t('scan.chooseQrImage')}
              onPress={() => void selectQrImage()}
              tone="neutral"
            />
          ) : null}
        </ScrollView>
        {state.hydrated && state.online && !sessionUnavailable && !errorKind && resolution ? (
          <ProductConfirmationActions
            alreadyBound={alreadyBound}
            binding={binding}
            onConfirm={() => void confirmQrAction()}
            onOpen={() => {
              if (resolution.kind === 'join') {
                openCabinet(resolution.cabinet.id);
              }
            }}
            onReset={resetScanner}
            resolution={resolution}
          />
        ) : null}
      </SafeAreaView>
    </KeyboardAvoidingView>
  );
}

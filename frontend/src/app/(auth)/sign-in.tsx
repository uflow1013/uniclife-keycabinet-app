import { Href, router } from 'expo-router';
import { useRef, useState } from 'react';
import { Keyboard, View } from 'react-native';

import { AppText } from '@/components/ui/app-text';
import {
  AuthErrorNotice,
  AuthField,
  AuthPrimaryButton,
  AuthScreen,
  AuthTextButton,
} from '@/features/auth/components/auth-ui';
import {
  authErrorKey,
  isValidEmail,
  normalizeEmail,
  useAuthActions,
} from '@/features/auth/use-auth-actions';
import { localPasswordResetEnabled } from '@/config/developer';
import { type TranslationKey, useTranslation } from '@/i18n';

const signUpRoute = '/(auth)/sign-up' as Href;
const forgotPasswordRoute = '/(auth)/forgot-password' as Href;
const homeRoute = '/(tabs)' as Href;

export default function SignInRoute() {
  const { t } = useTranslation();
  const { actions, online } = useAuthActions();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [emailError, setEmailError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [requestError, setRequestError] = useState<TranslationKey | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);
  const errorKey = requestError ?? (online ? null : 'auth.signIn.networkRequired');

  async function submit() {
    if (submitting.current) return;

    const nextEmail = normalizeEmail(email);
    const nextEmailError = isValidEmail(nextEmail) ? '' : t('auth.validation.email');
    const nextPasswordError = password ? '' : t('auth.validation.passwordRequired');

    setEmailError(nextEmailError);
    setPasswordError(nextPasswordError);
    setRequestError(null);

    if (nextEmailError || nextPasswordError) {
      return;
    }

    submitting.current = true;
    setIsSubmitting(true);
    Keyboard.dismiss();
    try {
      await actions.signIn({ email: nextEmail, password });
      router.replace(homeRoute);
    } catch (error) {
      const authKey = authErrorKey(error);
      setRequestError(authKey === 'auth.errors.offline' ? 'auth.signIn.networkRequired' : authKey);
    } finally {
      submitting.current = false;
      setIsSubmitting(false);
    }
  }

  return (
    <AuthScreen
      description={t('auth.signIn.description')}
      footer={
        <View className="flex-row flex-wrap items-center justify-center gap-1">
          <AppText variant="caption" tone="muted">
            {t('auth.signIn.noAccount')}
          </AppText>
          <AuthTextButton label={t('auth.signIn.createAccount')} onPress={() => router.push(signUpRoute)} />
        </View>
      }>
      <AuthField
        autoCapitalize="none"
        autoComplete="email"
        error={emailError}
        keyboardType="email-address"
        label={t('auth.fields.email')}
        onChangeText={(value) => {
          setEmail(value);
          setEmailError('');
        }}
        placeholder={t('auth.fields.emailPlaceholder')}
        returnKeyType="next"
        textContentType="emailAddress"
        value={email}
      />

      <AuthField
        autoCapitalize="none"
        autoComplete="current-password"
        error={passwordError}
        label={t('auth.fields.password')}
        onChangeText={(value) => {
          setPassword(value);
          setPasswordError('');
        }}
        onSubmitEditing={() => void submit()}
        placeholder={t('auth.fields.passwordPlaceholder')}
        returnKeyType="done"
        secureTextEntry
        textContentType="password"
        value={password}
      />

      {localPasswordResetEnabled ? (
        <AuthTextButton
          align="end"
          label={t('auth.signIn.forgotPassword')}
          onPress={() => router.push(forgotPasswordRoute)}
        />
      ) : null}

      {errorKey ? <AuthErrorNotice text={t(errorKey)} /> : null}

      <AuthPrimaryButton
        busy={isSubmitting}
        busyLabel={t('auth.signIn.signingIn')}
        label={t('auth.signIn.submit')}
        onPress={() => void submit()}
      />
    </AuthScreen>
  );
}

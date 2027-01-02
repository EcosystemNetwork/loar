/**
 * Login screen: a 6-digit code by email, a phone number and password, or
 * Google.
 *
 * Phone and Google only appear when they are set up: phone when the server
 * says so (`/auth/methods`), Google when the app has a client ID.
 */
import * as Google from 'expo-auth-session/providers/google';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import React, { useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '../../src/components/ui/Button';
import { useAuth } from '../../src/contexts/AuthContext';
import { getSignInMethods, requestRecoveryCode } from '../../src/lib/auth-client';

// expo-auth-session uses expo-web-browser under the hood; this call
// dismisses any lingering auth popup when the app resumes.
WebBrowser.maybeCompleteAuthSession();

const GOOGLE_WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
const GOOGLE_IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
const GOOGLE_ANDROID_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID;

const GOOGLE_ENABLED = Boolean(
  GOOGLE_WEB_CLIENT_ID || GOOGLE_IOS_CLIENT_ID || GOOGLE_ANDROID_CLIENT_ID
);

export default function LoginScreen() {
  const router = useRouter();
  const {
    isAuthenticated,
    isAuthenticating,
    error,
    clearError,
    requestCode,
    signInWithCode,
    signInWithPhone,
    signUpWithPhone,
    signInWithGoogle,
  } = useAuth();

  const [step, setStep] = useState<'contact' | 'otp'>('contact');
  const [channel, setChannel] = useState<'email' | 'phone'>('email');
  const [phoneEnabled, setPhoneEnabled] = useState(false);
  const [contact, setContact] = useState('');
  const [code, setCode] = useState('');
  const [isNewAccount, setIsNewAccount] = useState(false);
  const [password, setPassword] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // ── Google (only active when a client ID is configured) ────────────────
  const [googleRequest, googleResponse, promptGoogle] = Google.useAuthRequest({
    webClientId: GOOGLE_WEB_CLIENT_ID,
    iosClientId: GOOGLE_IOS_CLIENT_ID,
    androidClientId: GOOGLE_ANDROID_CLIENT_ID,
  });

  useEffect(() => {
    getSignInMethods()
      .then((methods) => setPhoneEnabled(methods.phone))
      .catch(() => undefined); // Email still works without the list.
  }, []);

  useEffect(() => {
    if (isAuthenticated) {
      router.replace('/(tabs)');
    }
  }, [isAuthenticated, router]);

  useEffect(() => {
    const message = error || localError;
    if (message) {
      Alert.alert('Sign-in failed', message, [
        {
          text: 'OK',
          onPress: () => {
            clearError();
            setLocalError(null);
          },
        },
      ]);
    }
  }, [error, localError, clearError]);

  useEffect(() => {
    if (googleResponse?.type !== 'success') return;
    const idToken = googleResponse.authentication?.idToken;
    if (!idToken) {
      setLocalError('Google returned no ID token');
      return;
    }
    signInWithGoogle(idToken).catch(() => undefined);
  }, [googleResponse, signInWithGoogle]);

  const isEmail = channel === 'email';

  const handleSendOTP = async () => {
    setLocalError(null);
    setIsSending(true);
    try {
      const result = isEmail
        ? await requestCode(contact)
        : await requestRecoveryCode(recoveryEmail);
      if (result.throttled) {
        setLocalError('Too many codes requested for this email. Try again in a few minutes.');
        return;
      }
      setStep('otp');
      if (result._devOtp) {
        // Dev mode: pre-fill so the flow is one-tap in local testing.
        setCode(result._devOtp);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to send code');
    } finally {
      setIsSending(false);
    }
  };

  const handleVerifyOTP = async () => {
    setLocalError(null);
    try {
      if (isEmail) await signInWithCode(contact, code);
      else await signUpWithPhone(contact, password, recoveryEmail, code);
    } catch {
      // Error is surfaced through AuthContext.error
    }
  };

  const handlePhone = async () => {
    // A new account confirms its recovery email with a code first.
    if (isNewAccount) return handleSendOTP();
    setLocalError(null);
    try {
      await signInWithPhone(contact, password);
    } catch {
      // Error is surfaced through AuthContext.error
    }
  };

  const handleGoogle = async () => {
    setLocalError(null);
    try {
      await promptGoogle();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Google sign-in failed');
    }
  };

  const loading = isSending || isAuthenticating;
  const canContinue = isEmail
    ? contact.includes('@') && contact.length <= 255
    : contact.replace(/\D/g, '').length >= 8 &&
      password.length >= (isNewAccount ? 8 : 1) &&
      (!isNewAccount || recoveryEmail.includes('@'));
  const canSubmitOtp = code.length >= 6 && !isAuthenticating;

  return (
    <SafeAreaView className="flex-1 bg-background">
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1"
      >
        <ScrollView
          className="flex-1"
          contentContainerStyle={{ flexGrow: 1 }}
          keyboardShouldPersistTaps="handled"
        >
          <View className="flex-1 px-6 pt-16 pb-8 gap-8">
            {/* Watching is public — let people back out of sign-in. */}
            <Pressable
              onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))}
              className="self-start -mt-8"
              accessibilityRole="button"
            >
              <Text className="text-text-secondary text-sm">← Keep watching</Text>
            </Pressable>
            {/* Brand */}
            <View className="items-center gap-4 pt-8">
              <View className="w-20 h-20 rounded-2xl bg-primary items-center justify-center">
                <Text className="text-4xl">⬡</Text>
              </View>
              <View className="items-center gap-2">
                <Text className="text-text-primary text-3xl font-bold">LOAR</Text>
                <Text className="text-text-secondary text-base text-center">
                  Sign in to manage your universes, credits and drafts
                </Text>
              </View>
            </View>

            <View className="flex-1" />

            {/* Form */}
            <View className="gap-4">
              {step === 'contact' ? (
                <>
                  <Text className="text-text-secondary text-sm">
                    {isEmail ? 'Email' : 'Phone number, with country code'}
                  </Text>
                  <TextInput
                    value={contact}
                    onChangeText={setContact}
                    placeholder={isEmail ? 'you@example.com' : '+1 555 123 4567'}
                    placeholderTextColor="#52525b"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete={isEmail ? 'email' : 'tel'}
                    keyboardType={isEmail ? 'email-address' : 'phone-pad'}
                    inputMode={isEmail ? 'email' : 'tel'}
                    returnKeyType="next"
                    editable={!loading}
                    onSubmitEditing={() => isEmail && canContinue && handleSendOTP()}
                    className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-text-primary text-base"
                  />
                  {!isEmail ? (
                    <TextInput
                      value={password}
                      onChangeText={setPassword}
                      placeholder={isNewAccount ? 'Password, at least 8 characters' : 'Password'}
                      placeholderTextColor="#52525b"
                      secureTextEntry
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete={isNewAccount ? 'new-password' : 'current-password'}
                      maxLength={128}
                      editable={!loading}
                      className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-text-primary text-base"
                    />
                  ) : null}
                  {!isEmail && isNewAccount ? (
                    <>
                      <TextInput
                        value={recoveryEmail}
                        onChangeText={setRecoveryEmail}
                        placeholder="Recovery email"
                        placeholderTextColor="#52525b"
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="email"
                        keyboardType="email-address"
                        editable={!loading}
                        className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-text-primary text-base"
                      />
                      <Text className="text-text-tertiary text-xs">
                        We send a code here now to check it works, and again if you ever forget your
                        password.
                      </Text>
                    </>
                  ) : null}
                  <Button
                    onPress={isEmail ? handleSendOTP : handlePhone}
                    loading={loading}
                    disabled={!canContinue}
                    fullWidth
                    size="lg"
                  >
                    {isEmail ? 'Continue with Email' : isNewAccount ? 'Continue' : 'Sign in'}
                  </Button>
                  {!isEmail ? (
                    <>
                      <Button
                        onPress={() => setIsNewAccount(!isNewAccount)}
                        disabled={loading}
                        fullWidth
                        variant="secondary"
                      >
                        {isNewAccount ? 'I already have an account' : 'Create an account'}
                      </Button>
                      {!isNewAccount ? (
                        <Text className="text-text-tertiary text-xs text-center">
                          Forgot your password? Reset it at loar.fun/login
                        </Text>
                      ) : null}
                    </>
                  ) : null}
                  {phoneEnabled ? (
                    <Button
                      onPress={() => {
                        setChannel(isEmail ? 'phone' : 'email');
                        setContact('');
                        setPassword('');
                      }}
                      disabled={loading}
                      fullWidth
                      variant="secondary"
                    >
                      {isEmail ? 'Use a phone number instead' : 'Use email instead'}
                    </Button>
                  ) : null}

                  {GOOGLE_ENABLED ? (
                    <>
                      <View className="flex-row items-center gap-3 py-2">
                        <View className="flex-1 h-px bg-zinc-800" />
                        <Text className="text-text-tertiary text-[10px] uppercase tracking-widest">
                          or
                        </Text>
                        <View className="flex-1 h-px bg-zinc-800" />
                      </View>
                      <Button
                        onPress={handleGoogle}
                        loading={loading}
                        disabled={!googleRequest}
                        fullWidth
                        size="lg"
                        variant="secondary"
                      >
                        Continue with Google
                      </Button>
                    </>
                  ) : null}
                </>
              ) : (
                <>
                  <Text className="text-text-secondary text-sm">
                    Enter the 6-digit code we sent to{'\n'}
                    <Text className="text-text-primary font-semibold">
                      {isEmail ? contact : recoveryEmail}
                    </Text>
                  </Text>
                  <TextInput
                    value={code}
                    onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    placeholderTextColor="#52525b"
                    keyboardType="number-pad"
                    inputMode="numeric"
                    maxLength={6}
                    autoFocus
                    editable={!loading}
                    onSubmitEditing={() => canSubmitOtp && handleVerifyOTP()}
                    className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-text-primary text-2xl font-mono tracking-[0.4em] text-center"
                  />
                  <Button
                    onPress={handleVerifyOTP}
                    loading={isAuthenticating}
                    disabled={!canSubmitOtp}
                    fullWidth
                    size="lg"
                  >
                    {isEmail ? 'Verify & Sign In' : 'Create account'}
                  </Button>
                  <Button
                    onPress={() => {
                      setStep('contact');
                      setCode('');
                      clearError();
                    }}
                    disabled={loading}
                    fullWidth
                    variant="secondary"
                  >
                    Use a different email
                  </Button>
                </>
              )}
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

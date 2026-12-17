import React, {useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import {useNavigation} from '@react-navigation/native';
import {BRAND} from '../config';
import {SESSION_DAYS, useChatSession} from '../session';
import {
  forgetCredentials,
  loadCredentials,
  offerBiometric,
  useBiometric,
} from '../../biometric';
import OtpPrompt from '../../components/OtpPrompt';
import {fieldAlign, knownText, mirror, t} from '../i18n';
import {OtpError, TwoFactor, TwoFactorNeeded} from '../../twoFactor';

// Messenger's own sign-in, with the same ERP username and password as the app. It stays
// signed in for SESSION_DAYS, unlike the other tabs.
export function SignInScreen({standalone}: {standalone?: boolean}) {
  const {signIn, verifyOtp, notice, lastUser} = useChatSession();
  const navigation = useNavigation();
  const [username, setUsername] = useState(lastUser);
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const biometric = useBiometric();
  // Two-factor step; the username and password wait in memory only, until success or Back.
  const [challenge, setChallenge] = useState<TwoFactor | null>(null);
  const pending = useRef<{user: string; pass: string; viaBiometric: boolean} | null>(
    null,
  );
  useEffect(() => {
    if (lastUser) setUsername(u => u || lastUser);
  }, [lastUser]);
  useEffect(
    () => () => {
      pending.current = null;
    },
    [],
  );

  async function submitOtp(code: string) {
    const waiting = pending.current;
    if (!waiting || !challenge) throw new OtpError('expired');
    await verifyOtp(challenge.tmpId, code, waiting.user);
    pending.current = null;
    if (!waiting.viaBiometric) offerBiometric(waiting.user.trim(), waiting.pass);
  }
  function leaveOtp(message?: string) {
    pending.current = null;
    setChallenge(null);
    setError(message || '');
  }

  // viaBiometric: the username and password came from Face ID, not the fields.
  async function submit(
    user = username,
    pass = password,
    viaBiometric = false,
  ) {
    if (!user.trim() || !pass)
      return setError(t('signin.enter'));
    setBusy(true);
    setError('');
    try {
      await signIn(user, pass);
      if (!viaBiometric) offerBiometric(user.trim(), pass);
    } catch (e: any) {
      if (e instanceof TwoFactorNeeded) {
        pending.current = {user, pass, viaBiometric};
        setChallenge(e.challenge);
        setBusy(false);
        return;
      }
      if (viaBiometric && e.message === 'Wrong username or password.') {
        // The password was changed since Face ID saved it.
        await forgetCredentials();
        biometric.refresh();
        setError(t('signin.password.changed', {method: biometric.label || ''}));
      } else setError(e.message ? knownText(e.message) : t('signin.failed'));
      setBusy(false);
    }
  }

  async function submitWithBiometric() {
    const saved = await loadCredentials();
    if (!saved) return; // cancelled
    setUsername(saved.username);
    submit(saved.username, saved.password, true);
  }
  return (
    <SafeAreaView
      style={styles.root}
      edges={['top', 'left', 'right', 'bottom']}>
      {standalone && navigation.canGoBack() ? (
        <Pressable
          onPress={() => navigation.goBack()}
          style={styles.back}
          accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
      ) : null}
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled">
          <View style={styles.icon}>
            <Ionicons name="chatbubbles" size={40} color="#fff" />
          </View>
          {challenge ? (
            <OtpPrompt
              challenge={challenge}
              theme="dark"
              onSubmit={submitOtp}
              onBack={leaveOtp}
            />
          ) : (
          <>
          <Text style={styles.title}>{t('app.name')}</Text>
          <Text style={styles.sub}>{t('signin.intro', {n: SESSION_DAYS})}</Text>
          <Text style={styles.sub}>{t('signin.who')}</Text>
          {notice ? <Text style={styles.notice}>{knownText(notice)}</Text> : null}
          <TextInput
            style={[styles.input, fieldAlign(username)]}
            value={username}
            onChangeText={setUsername}
            placeholder={t('signin.username')}
            testID="messenger-signin-username"
            placeholderTextColor={BRAND.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            textContentType="username"
          />
          <View style={styles.passRow}>
            <TextInput
              style={[styles.input, styles.flex, styles.noMargin, fieldAlign(password)]}
              value={password}
              onChangeText={setPassword}
              placeholder={t('signin.password')}
              testID="messenger-signin-password"
              placeholderTextColor={BRAND.muted}
              secureTextEntry={!show}
              textContentType="password"
              onSubmitEditing={() => submit()}
              returnKeyType="go"
            />
            <Pressable
              onPress={() => setShow(!show)}
              style={styles.eye}
              accessibilityLabel={show ? t('signin.hide.password') : t('signin.show.password')}>
              <Ionicons
                name={show ? 'eye-off' : 'eye'}
                size={22}
                color={BRAND.sub}
              />
            </Pressable>
          </View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Pressable
            style={[styles.button, busy && styles.busy]}
            onPress={() => submit()}
            disabled={busy}
            testID="messenger-signin-submit">
            {busy ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <>
                <Text style={styles.buttonText}>{t('signin.button')}</Text>
                <Text style={styles.buttonNote}>
                  {t('signin.stays', {days: SESSION_DAYS})}
                </Text>
              </>
            )}
          </Pressable>
          {biometric.label && biometric.user ? (
            <Pressable
              style={[styles.bioButton, busy && styles.busy]}
              onPress={submitWithBiometric}
              disabled={busy}
              accessibilityLabel={t('signin.with', {method: biometric.label})}>
              <Text style={styles.bioText}>{t('signin.with', {method: biometric.label})}</Text>
            </Pressable>
          ) : null}
          </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  flex: {flex: 1},
  back: {padding: 12, alignSelf: 'flex-start'},
  body: {flexGrow: 1, justifyContent: 'center', padding: 24, gap: 12},
  icon: {
    alignSelf: 'center',
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {color: '#fff', fontSize: 26, fontWeight: '700', textAlign: 'center'},
  sub: {color: '#c7d2e0', textAlign: 'center', lineHeight: 20, marginBottom: 8},
  notice: {
    color: '#fde68a',
    textAlign: 'center',
    backgroundColor: 'rgba(253,230,138,0.12)',
    padding: 10,
    borderRadius: 8,
  },
  input: {
    backgroundColor: '#fff',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 16,
    color: BRAND.text,
  },
  noMargin: {margin: 0},
  passRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 10,
  },
  eye: {padding: 12},
  error: {color: '#fecaca', textAlign: 'center'},
  button: {
    backgroundColor: BRAND.accent,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 6,
  },
  busy: {opacity: 0.7},
  bioButton: {
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
  },
  bioText: {color: '#fff', fontSize: 16, fontWeight: '600'},
  buttonText: {color: '#fff', fontSize: 16, fontWeight: '700'},
  buttonNote: {color: 'rgba(255,255,255,0.8)', fontSize: 12, marginTop: 2},
});

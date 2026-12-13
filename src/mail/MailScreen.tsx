import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {WebView, type WebViewMessageEvent} from 'react-native-webview';
import {useFocusEffect} from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import OtpPrompt from '../components/OtpPrompt';
import {TwoFactorNeeded, deviceLang, type TwoFactor} from '../twoFactor';
import {biometricUser, loadCredentials, useBiometric} from '../biometric';
import {MAIL_URL, navDecision, parseMailMessage} from './mailLinks';
import {afterCheck, firstStep, MAIL_SESSION_DAYS, type AskReason} from './mailSession';
import {
  checkMailSession,
  forgetMailSession,
  keepMailSession,
  loadMailSession,
  mailSignIn,
  mailSignInWithOtp,
  recentlyPrimed,
} from './mailAuth';
import {setMailBadge} from './mailBadge';
import {openMailFile} from './mailFiles';
import {useMaybeMessenger} from '../messenger/store';
import {openChat} from '../messenger/navigation';

// Durar Mail in the app: ERP's /mail page (the Mail block's phone layout) in a WebView,
// signed in with Mail's own 30-day ERP session (mailAuth.ts). Android's Back steps back
// inside Mail (message → list) before it leaves; attachments open in the phone's viewer;
// other links open outside the app; the unread count goes on the app icon; a mail
// notification opens its message (route param `link`, a /mail#open=… address); a contact
// card's Chat or Call opens that person's chat in Messenger (the call buttons are there).

const BLUE = '#103BA9';
const GREY = '#F3F4F6';
const LAST_USER = 'mail.lastUser'; // the username last signed in with (not secret)
const READY_TIMEOUT_MS = 15_000;

const TEXT = {
  en: {
    title: 'Durar Mail',
    none: `Sign in with your ERP username and password. Durar Mail then stays signed in for ${MAIL_SESSION_DAYS} days.`,
    expired: `For security, Durar Mail asks for your password every ${MAIL_SESSION_DAYS} days. Sign in again.`,
    ended: 'Your Durar Mail sign-in ended. Sign in again.',
    username: 'Username or email',
    password: 'Password',
    signIn: 'Sign in',
    with: (label: string) => `Sign in with ${label}`,
    back: 'Back',
    close: 'Close',
    loading: 'Opening Durar Mail…',
    missing: 'Enter your username and password.',
    file: "Couldn't open the file",
    chat: "Couldn't open the chat",
  },
  ar: {
    title: 'بريد درر',
    none: `سجّل الدخول باسم المستخدم وكلمة المرور في ERP. يبقى بريد درر مسجّلًا لمدة ${MAIL_SESSION_DAYS} يومًا.`,
    expired: `لأمانك، يطلب بريد درر كلمة المرور كل ${MAIL_SESSION_DAYS} يومًا. سجّل الدخول مجددًا.`,
    ended: 'انتهى تسجيل دخولك إلى بريد درر. سجّل الدخول مجددًا.',
    username: 'اسم المستخدم أو البريد',
    password: 'كلمة المرور',
    signIn: 'تسجيل الدخول',
    with: (label: string) => `تسجيل الدخول باستخدام ${label}`,
    back: 'رجوع',
    close: 'إغلاق',
    loading: 'جارٍ فتح بريد درر…',
    missing: 'أدخل اسم المستخدم وكلمة المرور.',
    file: 'تعذّر فتح الملف',
    chat: 'تعذّر فتح المحادثة',
  },
};

// Tells the app when ERP showed /mail signed out (its sign-in link), so the app signs in.
const GUEST_CHECK = `(function () {
  function check() {
    if (document.getElementById('durar-mail-signin') && window.ReactNativeWebView)
      window.ReactNativeWebView.postMessage(JSON.stringify({type: 'durar-mail-guest'}));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check);
  else check();
})();
true;`;

type Phase =
  | {name: 'loading'}
  | {name: 'signin'; reason: AskReason; error?: string}
  | {name: 'otp'; challenge: TwoFactor; typed: boolean; username: string}
  | {name: 'web'};

export default function MailScreen({navigation, route}: {navigation: any; route: any}) {
  const lang = deviceLang();
  const t = TEXT[lang];
  const biometric = useBiometric();
  const web = useRef<WebView>(null);
  const [phase, setPhase] = useState<Phase>({name: 'loading'});
  const [url, setUrl] = useState(MAIL_URL);
  const [webKey, setWebKey] = useState(0);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const depth = useRef(0);
  const signedOutOnce = useRef(false);
  const pendingLink = useRef<string | null>(null);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  const ask = useCallback((reason: AskReason, error?: string) => {
    if (!live.current) return;
    setBusy(false);
    setPassword('');
    setPhase({name: 'signin', reason, error});
  }, []);

  const openWeb = useCallback(() => {
    if (!live.current) return;
    signedOutOnce.current = false;
    depth.current = 0;
    setReady(false);
    setUrl(pendingLink.current || MAIL_URL);
    pendingLink.current = null;
    setWebKey(k => k + 1);
    setBusy(false);
    setPhase({name: 'web'});
  }, []);

  // A new session: kept, put in the WebView's cookies, then the page.
  const finish = useCallback(
    async (signed: {sid: string; user: string}, typed: boolean, name: string) => {
      await keepMailSession(signed, typed);
      await AsyncStorage.setItem(LAST_USER, name.trim()).catch(() => {});
      await checkMailSession(signed.sid, true);
      openWeb();
    },
    [openWeb],
  );

  const signInWith = useCallback(
    async (name: string, pass: string, typed: boolean, reason: AskReason) => {
      setBusy(true);
      try {
        await finish(await mailSignIn(name, pass), typed, name);
      } catch (error: any) {
        if (!live.current) return;
        setBusy(false);
        if (error instanceof TwoFactorNeeded) setPhase({name: 'otp', challenge: error.challenge, typed, username: name});
        else ask(reason, String(error?.message || ''));
      }
    },
    [ask, finish],
  );

  // Face ID sign-in again (the session ended within the 30 days); cancelled → the form.
  const biometricSignIn = useCallback(
    async (reason: AskReason) => {
      const creds = await loadCredentials();
      if (!creds) return ask(reason);
      return signInWith(creds.username, creds.password, false, reason);
    },
    [ask, signInWith],
  );

  // Opening Mail: the saved session, checked; or Face ID; or the form.
  const start = useCallback(async () => {
    setPhase({name: 'loading'});
    const saved = await loadMailSession();
    const step = firstStep(saved);
    if (step.kind === 'ask') {
      if (step.reason === 'expired') await forgetMailSession();
      return ask(step.reason);
    }
    // Checked (and its cookie put in place) a moment ago, at app start or on the way back
    // to the app: the page opens without waiting for ERP again.
    if (recentlyPrimed(step.session.sid)) return openWeb();
    const outcome = await checkMailSession(step.session.sid, true);
    const next = afterCheck(step.session, outcome, await biometricUser());
    if (next.kind === 'open') return openWeb();
    if (next.kind === 'biometric') return biometricSignIn('ended');
    return ask(next.reason);
  }, [ask, biometricSignIn, openWeb]);

  useEffect(() => {
    AsyncStorage.getItem(LAST_USER)
      .then(name => live.current && name && setUsername(u => u || name))
      .catch(() => {});
    start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (biometric.user) setUsername(u => u || biometric.user || '');
  }, [biometric.user]);

  // A mail notification's message: into the open page, or the page opens on it.
  const link: string | undefined = route?.params?.link;
  useEffect(() => {
    if (!link) return;
    navigation.setParams?.({link: undefined});
    if (phase.name === 'web' && ready) {
      const hash = link.slice(link.indexOf('#'));
      web.current?.injectJavaScript(`location.hash = ${JSON.stringify(hash)}; true;`);
    } else if (phase.name === 'web') {
      pendingLink.current = link;
      openWeb();
    } else pendingLink.current = link;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link]);

  // ERP showed the page signed out: check once (a cookie that didn't take), then sign in.
  const signedOut = useCallback(async () => {
    const saved = await loadMailSession();
    if (!saved) return ask('none');
    if (!signedOutOnce.current) {
      signedOutOnce.current = true;
      const outcome = await checkMailSession(saved.sid, true);
      if (outcome === 'alive') return setWebKey(k => k + 1);
    }
    const next = afterCheck(saved, 'ended', await biometricUser());
    if (next.kind === 'biometric') return biometricSignIn('ended');
    return ask('ended');
  }, [ask, biometricSignIn]);

  const openFile = useCallback(
    (fileUrl: string, name: string) => {
      openMailFile(fileUrl, name).catch((error: any) => Alert.alert(t.file, String(error?.message || '')));
    },
    [t.file],
  );

  // Messenger has its own sign-in: signed out, the Messenger screen asks for it first.
  const messenger = useMaybeMessenger();
  const openPersonChat = useCallback(
    async (user: string) => {
      if (!messenger) return navigation.navigate('Messenger');
      try {
        openChat(await messenger.openDirect(user));
      } catch (error: any) {
        Alert.alert(t.chat, String(error?.message || ''));
      }
    },
    [messenger, navigation, t.chat],
  );

  const onMessage = (event: WebViewMessageEvent) => {
    const message = parseMailMessage(event.nativeEvent.data);
    if (!message) return;
    if (message.type === 'unread') setMailBadge(message.count);
    else if (message.type === 'depth') depth.current = message.depth;
    else if (message.type === 'file') openFile(message.url, message.name);
    else if (message.type === 'ready') setReady(true);
    else if (message.type === 'close') navigation.goBack();
    else if (message.type === 'guest') signedOut();
    else if (message.type === 'error') setReady(true);
    else if (message.type === 'chat') void openPersonChat(message.user);
  };

  // Where a navigation may go (mailLinks.navDecision).
  const decide = (target: string, topFrame: boolean) => {
    const decision = navDecision(target, topFrame);
    if (decision === 'allow') return true;
    if (decision === 'login') signedOut();
    else if (decision === 'file') openFile(target, decodeURIComponent(target.split('?')[0].split('/').pop() || 'attachment'));
    else if (decision === 'outside') Linking.openURL(target).catch(() => {});
    return false;
  };

  // Android's Back: a level inside Mail first (the drawer, the message, the composer).
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (phase.name !== 'web' || depth.current <= 0) return false;
        web.current?.goBack();
        return true;
      });
      return () => sub.remove();
    }, [phase.name]),
  );

  useEffect(() => {
    if (phase.name !== 'web' || ready) return;
    const timer = setTimeout(() => setReady(true), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [phase.name, ready, webKey]);

  if (phase.name === 'web') {
    return (
      <SafeAreaView style={styles.page} edges={['top', 'bottom']}>
        <WebView
          key={webKey}
          ref={web}
          source={{uri: url}}
          style={styles.web}
          // Mail's session is in the phone's cookie store (mailAuth.checkMailSession).
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          javaScriptEnabled
          domStorageEnabled
          mixedContentMode="never"
          setSupportMultipleWindows
          onShouldStartLoadWithRequest={req => decide(req.url, (req as any).isTopFrame !== false)}
          onOpenWindow={e => {
            const target = e.nativeEvent.targetUrl;
            if (target && decide(target, true)) web.current?.injectJavaScript(`location.href = ${JSON.stringify(target)}; true;`);
          }}
          injectedJavaScript={GUEST_CHECK}
          onMessage={onMessage}
          onContentProcessDidTerminate={() => web.current?.reload()}
          onRenderProcessGone={() => web.current?.reload()}
          overScrollMode="never"
          bounces={false}
          textZoom={100}
          allowsLinkPreview={false}
        />
        {!ready ? (
          <View style={styles.loading} pointerEvents="none">
            <ActivityIndicator color={BLUE} size="large" />
            <Text style={styles.muted}>{t.loading}</Text>
          </View>
        ) : null}
      </SafeAreaView>
    );
  }

  if (phase.name === 'otp') {
    return (
      <SafeAreaView style={styles.form} edges={['top', 'bottom']}>
        <OtpPrompt
          challenge={phase.challenge}
          theme="light"
          onSubmit={async code => {
            const signed = await mailSignInWithOtp(phase.challenge.tmpId, code);
            await finish(signed, phase.typed, phase.username);
          }}
          onBack={message => ask('ended', message)}
        />
      </SafeAreaView>
    );
  }

  if (phase.name === 'loading') {
    return (
      <SafeAreaView style={[styles.page, styles.center]} edges={['top', 'bottom']}>
        <ActivityIndicator color={BLUE} size="large" />
        <Text style={styles.muted}>{t.loading}</Text>
      </SafeAreaView>
    );
  }

  const rtl = lang === 'ar';
  const submit = () => {
    if (!username.trim() || !password) return ask(phase.reason, t.missing);
    signInWith(username, password, true, phase.reason);
  };
  return (
    <SafeAreaView style={styles.form} edges={['top', 'bottom']}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.formBody} keyboardShouldPersistTaps="handled">
          <TouchableOpacity accessibilityRole="button" onPress={() => navigation.goBack()} style={styles.backButton} hitSlop={8}>
            <Text style={styles.backText}>{rtl ? `${t.back} ›` : `‹ ${t.back}`}</Text>
          </TouchableOpacity>
          <Text style={[styles.title, rtl && styles.rtl]}>{t.title}</Text>
          <Text style={[styles.notice, rtl && styles.rtl]}>{t[phase.reason]}</Text>
          {phase.error ? <Text style={[styles.error, rtl && styles.rtl]}>{phase.error}</Text> : null}
          <TextInput
            style={[styles.input, rtl && styles.rtl]}
            value={username}
            onChangeText={setUsername}
            placeholder={t.username}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            textContentType="username"
            editable={!busy}
          />
          <TextInput
            style={[styles.input, rtl && styles.rtl]}
            value={password}
            onChangeText={setPassword}
            placeholder={t.password}
            secureTextEntry
            textContentType="password"
            onSubmitEditing={submit}
            editable={!busy}
          />
          <TouchableOpacity accessibilityRole="button" style={[styles.primary, busy && styles.disabled]} onPress={submit} disabled={busy}>
            {busy ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.primaryText}>{t.signIn}</Text>}
          </TouchableOpacity>
          {biometric.label && biometric.user ? (
            <TouchableOpacity accessibilityRole="button" style={styles.secondary} onPress={() => biometricSignIn(phase.reason)} disabled={busy}>
              <Text style={styles.secondaryText}>{t.with(biometric.label)}</Text>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: {flex: 1},
  page: {flex: 1, backgroundColor: GREY},
  web: {flex: 1, backgroundColor: GREY},
  center: {alignItems: 'center', justifyContent: 'center', gap: 12},
  loading: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: GREY,
    gap: 12,
  },
  muted: {fontSize: 14, color: '#6B7280', textAlign: 'center'},
  form: {flex: 1, backgroundColor: '#FFFFFF'},
  formBody: {padding: 24, gap: 14},
  backButton: {alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center'},
  backText: {color: BLUE, fontSize: 16, fontWeight: '600'},
  title: {fontSize: 26, fontWeight: '700', color: BLUE},
  notice: {fontSize: 15, color: '#374151', lineHeight: 21},
  error: {fontSize: 14, color: '#B91C1C'},
  input: {
    minHeight: 48,
    borderRadius: 8,
    backgroundColor: '#F5F5F5',
    paddingHorizontal: 14,
    fontSize: 16,
    color: '#000000',
  },
  rtl: {textAlign: 'right', writingDirection: 'rtl'},
  primary: {minHeight: 48, borderRadius: 8, backgroundColor: BLUE, alignItems: 'center', justifyContent: 'center'},
  primaryText: {color: '#FFFFFF', fontSize: 16, fontWeight: '700'},
  disabled: {opacity: 0.6},
  secondary: {minHeight: 44, alignItems: 'center', justifyContent: 'center'},
  secondaryText: {color: BLUE, fontSize: 15, fontWeight: '600'},
});

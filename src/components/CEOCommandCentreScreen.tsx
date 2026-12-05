import React, {useCallback, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, BackHandler, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import {WebView, type WebViewNavigation} from 'react-native-webview';
import {useFocusEffect} from '@react-navigation/native';
import {ArrowLeft, RefreshCw} from 'lucide-react-native';
import {CEO_URL, ceoInjection, isLoginUrl} from '../ceo/ceoCommandCentre';

const BLUE = '#103BA9';
// If the dashboard hasn't said it's ready by then, show the page anyway (ERP's own
// skeleton or error is better than a spinner that never ends).
const READY_TIMEOUT_MS = 15000;

// The ERP CEO Command Centre, full screen, with the app's ERP sign-in (shared cookies).
export default function CEOCommandCentreScreen({navigation}: {navigation: any}) {
  const web = useRef<WebView>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [ready, setReady] = useState(false);
  const [signIn, setSignIn] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const script = useMemo(() => ceoInjection(), []);

  const reload = useCallback(() => {
    setFailed(null);
    setReady(false);
    web.current?.reload();
  }, []);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={styles.headerButtons}>
          {canGoBack ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Back"
              hitSlop={8}
              style={styles.headerButton}
              onPress={() => web.current?.goBack()}>
              <ArrowLeft size={22} color="#FFFFFF" />
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Reload"
            hitSlop={8}
            style={styles.headerButton}
            onPress={reload}>
            <RefreshCw size={20} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      ),
    });
  }, [navigation, canGoBack, reload]);

  // Android's back button steps back inside the page first (an ERP document opened from
  // the dashboard), and only then leaves the screen.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (!canGoBack) return false;
        web.current?.goBack();
        return true;
      });
      return () => sub.remove();
    }, [canGoBack]),
  );

  // Not ready after a while: show whatever ERP has drawn.
  React.useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setReady(true), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  const onNavigation = (nav: WebViewNavigation) => {
    setCanGoBack(nav.canGoBack);
    const login = isLoginUrl(nav.url);
    setSignIn(login);
    if (login) setReady(true);
  };

  if (failed) {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>Couldn't open the Command Centre</Text>
        <Text style={styles.muted}>Check your connection and try again.</Text>
        <TouchableOpacity accessibilityRole="button" style={styles.retry} onPress={reload}>
          <Text style={styles.retryText}>Try again</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {signIn ? (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>
            Your ERP sign-in has ended. Sign in below to return to the dashboard.
          </Text>
        </View>
      ) : null}
      <WebView
        ref={web}
        source={{uri: CEO_URL}}
        style={styles.web}
        // The app signed in to ERP already: use its cookies (on iPhone too).
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        javaScriptEnabled
        domStorageEnabled
        mixedContentMode="never"
        setSupportMultipleWindows={false}
        onShouldStartLoadWithRequest={({url}) => url.startsWith('https://') || url === 'about:blank'}
        injectedJavaScriptBeforeContentLoaded={script}
        injectedJavaScript={script}
        onMessage={e => {
          if (e.nativeEvent.data === 'ceo-ready') setReady(true);
        }}
        onOpenWindow={e => {
          const url = e.nativeEvent.targetUrl;
          if (url) web.current?.injectJavaScript(`location.href = ${JSON.stringify(url)}; true;`);
        }}
        onNavigationStateChange={onNavigation}
        onError={e => setFailed(e.nativeEvent.description || 'error')}
        onContentProcessDidTerminate={() => web.current?.reload()}
        onRenderProcessGone={() => web.current?.reload()}
        overScrollMode="never"
        bounces={false}
        allowsBackForwardNavigationGestures
        textZoom={100}
      />
      {!ready ? (
        <View style={styles.loading} pointerEvents="none">
          <ActivityIndicator color={BLUE} size="large" />
          <Text style={styles.muted}>Loading the Command Centre…</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: '#F3F4F6'},
  web: {flex: 1, backgroundColor: '#F3F4F6'},
  headerButtons: {flexDirection: 'row', alignItems: 'center', marginRight: 6},
  headerButton: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  loading: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F3F4F6',
    gap: 12,
  },
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8},
  title: {fontSize: 17, fontWeight: '700', color: '#111827', textAlign: 'center'},
  muted: {fontSize: 14, color: '#6B7280', textAlign: 'center'},
  retry: {marginTop: 12, backgroundColor: BLUE, borderRadius: 8, paddingHorizontal: 20, paddingVertical: 12},
  retryText: {color: '#FFFFFF', fontWeight: '700', fontSize: 15},
  notice: {backgroundColor: '#FEF3C7', paddingHorizontal: 14, paddingVertical: 10},
  noticeText: {color: '#92400E', fontSize: 13},
});

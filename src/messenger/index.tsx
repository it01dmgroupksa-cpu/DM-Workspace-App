import React, {useEffect, useState} from 'react';
import {watchNetwork} from './deliveries';
import {ActivityIndicator, StyleSheet, Text, View} from 'react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {createStackNavigator} from '@react-navigation/stack';
import {BRAND} from './config';
import {MessengerProvider, useMaybeMessenger} from './store';
import {CallProvider} from './calls';
import {PushBridge} from './push';
import {ShareBridge} from './share/ShareBridge';
import {AppUpdatePrompt} from './components/AppUpdatePrompt';
import {SilentUpdateNotice} from './components/SilentUpdateNotice';
import {ChatSessionProvider, useChatSession} from './session';
import {StandaloneContext, type MessengerStack} from './navigation';
import {ChatsScreen} from './screens/ChatsScreen';
import {ChatScreen} from './screens/ChatScreen';
import {SettingsScreen} from './screens/SettingsScreen';
import {BatteryGuideScreen} from './screens/BatteryGuideScreen';
import {InfoScreen} from './screens/InfoScreen';
import {MediaScreen} from './screens/MediaScreen';
import {NewChatScreen} from './screens/NewChatScreen';
import {BroadcastsScreen} from './screens/BroadcastsScreen';
import {BroadcastScreen} from './screens/BroadcastScreen';
import {SignInScreen} from './screens/SignInScreen';
import {DiagnosticsScreen} from './screens/DiagnosticsScreen';
import {PendingScreen} from './screens/PendingScreen';
import {ReportProblemScreen} from './screens/ReportProblemScreen';
import {installErrorReporting} from './telemetry';
import {logError, startErrorLog} from './errorLog';
import {setRunSummary, startDeviceHealth} from './deviceHealth';
import {warmChatStore} from './outbox';
import {startBackgroundCpu} from './backgroundCpu';
import {startDiagnostics} from './diagnostics';
import {attachVoice} from './voice';
import {dirStyle, isRTL} from './i18n';

// JavaScript errors reach Crashlytics alongside native crashes (telemetry.ts).
installErrorReporting();
startErrorLog();
// Builds with Messenger's own store (kvStore.ts): opened now, so the first chat reads don't wait.
warmChatStore();
// Builds with DmDiagnostics: this run's app update, kept with how it ends (at once, so a crash in
// the first seconds has it too); why the last run ended (a crash, "not responding"), a little later.
setRunSummary();
setTimeout(startDeviceHealth, 5000);
// Start-up times and call quality for the panel's Person diagnostics page (diagnostics.ts).
startDiagnostics();
// What was busy while the app was in the background, for the error log (backgroundCpu.ts).
startBackgroundCpu();

export {navigationRef, navigationReady} from './navigation';
export {messengerStart, startPlace, watchPlace, type Place} from './entry';
export {useUnread} from './store';
export {useChatSession, whyMessengerSignInFailed} from './session';
// "Report a problem" (route ReportProblem in Messenger's screens), for other screens to link to.
export {ReportProblemScreen} from './screens/ReportProblemScreen';
export {markFirstScreen} from './diagnostics';

// A screen that throws while drawing: logged (errorLog.ts) and shown as a short message with a way back,
// instead of a blank app.
class DrawGuard extends React.Component<{children: React.ReactNode}, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError() {
    return {failed: true};
  }
  componentDidCatch(error: unknown, info: {componentStack?: string | null}) {
    logError('render', error, {screen: String(info?.componentStack || '').trim().split('\n')[0].slice(0, 200)});
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={[styles.fill, styles.guard]}>
        <Text style={styles.guardText}>Something went wrong on this screen. It has been reported.</Text>
        <Text style={styles.guardButton} onPress={() => this.setState({failed: false})}>
          Try again
        </Text>
      </View>
    );
  }
}

function Signed({children}: {children: React.ReactNode}) {
  const {session} = useChatSession();
  return (
    <MessengerProvider user={session?.user ?? null}>
      <View style={styles.fill}>
        <CallProvider>
          {children}
          <Push />
        </CallProvider>
      </View>
    </MessengerProvider>
  );
}
function Push() {
  return useMaybeMessenger() ? (
    <>
      <PushBridge />
      <ShareBridge />
      <AppUpdatePrompt />
      <VoiceBridge />
      <DeliveryBridge />
    </>
  ) : null;
}
// Voice notes play in one player for the whole app (voice.ts), tied to the signed-in Messenger.
function VoiceBridge() {
  const messenger = useMaybeMessenger();
  useEffect(() => (messenger ? attachVoice(messenger) : undefined), [messenger]);
  return null;
}

// Delivery card taps and photos saved with no network go once it is back, even if no card is open.
function DeliveryBridge() {
  useEffect(() => watchNetwork(), []);
  return null;
}

// Wraps the whole app. Messenger follows its own sign-in (session.tsx), not the
// other tabs', so messages and calls arrive whichever screen is open, signed in to
// the rest of the app or not.
export function MessengerRoot({children}: {children: React.ReactNode}) {
  return (
    <SafeAreaProvider>
      <ChatSessionProvider>
        <DrawGuard>
          <Signed>{children}</Signed>
        </DrawGuard>
        <SilentUpdateNotice />
      </ChatSessionProvider>
    </SafeAreaProvider>
  );
}

const Stack = createStackNavigator<MessengerStack>();

// Messenger's screens, right to left when the phone is in Arabic (i18n.ts); the rest of the
// app stays left to right. In Arabic a new screen comes in from the left and the back swipe
// starts at the right edge, mirroring English.
const SCREEN_OPTIONS = {headerShown: false} as const;
const SCREEN_OPTIONS_RTL = {headerShown: false, gestureDirection: 'horizontal-inverted'} as const;
function Chats({standalone}: {standalone?: boolean}) {
  return (
    <View style={[styles.fill, dirStyle()]}>
      <ChatsContent standalone={standalone} />
    </View>
  );
}
function ChatsContent({standalone}: {standalone?: boolean}) {
  const {status} = useChatSession();
  // The saved sign-in is read from the phone (a few milliseconds): a spinner only if it takes
  // longer than a moment, so a normal start shows no flash before the chats.
  if (status === 'loading') return <SlowSpinner />;
  if (status === 'signedOut') return <SignInScreen standalone={standalone} />;
  return (
    <StandaloneContext.Provider value={!!standalone}>
      <Stack.Navigator screenOptions={isRTL() ? SCREEN_OPTIONS_RTL : SCREEN_OPTIONS}>
        <Stack.Screen name="Chats" component={ChatsScreen} />
        <Stack.Screen name="Chat" component={ChatScreen} />
        <Stack.Screen name="Settings" component={SettingsScreen} />
        <Stack.Screen name="BatteryGuide" component={BatteryGuideScreen} />
        <Stack.Screen name="Info" component={InfoScreen} />
        <Stack.Screen name="Media" component={MediaScreen} />
        <Stack.Screen name="NewChat" component={NewChatScreen} />
        <Stack.Screen name="Broadcasts" component={BroadcastsScreen} />
        <Stack.Screen name="Broadcast" component={BroadcastScreen} />
        <Stack.Screen name="Diagnostics" component={DiagnosticsScreen} />
        <Stack.Screen name="Pending" component={PendingScreen} />
        <Stack.Screen name="ReportProblem" component={ReportProblemScreen} />
      </Stack.Navigator>
    </StandaloneContext.Provider>
  );
}
function SlowSpinner() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View style={[styles.fill, styles.center]}>
      {slow ? <ActivityIndicator color={BRAND.navy} /> : null}
    </View>
  );
}
// The Chat tab, for employees signed in to the app.
export function MessengerTab() {
  return <Chats />;
}
// Messenger on its own, from the sign-in page or a notification.
export function MessengerScreen() {
  return <Chats standalone />;
}

const styles = StyleSheet.create({
  fill: {flex: 1},
  center: {alignItems: 'center', justifyContent: 'center'},
  guard: {alignItems: 'center', justifyContent: 'center', padding: 24},
  guardText: {fontSize: 15, textAlign: 'center', color: '#344054'},
  guardButton: {marginTop: 16, fontSize: 15, fontWeight: '600', color: '#1d4ed8'},
});

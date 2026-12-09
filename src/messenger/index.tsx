import React, {useEffect} from 'react';
import {ActivityIndicator, StyleSheet, View} from 'react-native';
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
import {InfoScreen} from './screens/InfoScreen';
import {MediaScreen} from './screens/MediaScreen';
import {NewChatScreen} from './screens/NewChatScreen';
import {BroadcastsScreen} from './screens/BroadcastsScreen';
import {BroadcastScreen} from './screens/BroadcastScreen';
import {SignInScreen} from './screens/SignInScreen';
import {DiagnosticsScreen} from './screens/DiagnosticsScreen';
import {installErrorReporting} from './telemetry';
import {attachVoice} from './voice';
import {dirStyle, isRTL} from './i18n';

// JavaScript errors reach Crashlytics alongside native crashes (telemetry.ts).
installErrorReporting();

export {navigationRef, navigationReady} from './navigation';
export {messengerStart, startPlace, watchPlace, type Place} from './entry';
export {useUnread} from './store';
export {useChatSession, whyMessengerSignInFailed} from './session';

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
    </>
  ) : null;
}
// Voice notes play in one player for the whole app (voice.ts), tied to the signed-in Messenger.
function VoiceBridge() {
  const messenger = useMaybeMessenger();
  useEffect(() => (messenger ? attachVoice(messenger) : undefined), [messenger]);
  return null;
}

// Wraps the whole app. Messenger follows its own sign-in (session.tsx), not the
// other tabs', so messages and calls arrive whichever screen is open, signed in to
// the rest of the app or not.
export function MessengerRoot({children}: {children: React.ReactNode}) {
  return (
    <SafeAreaProvider>
      <ChatSessionProvider>
        <Signed>{children}</Signed>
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
  if (status === 'loading')
    return (
      <View style={[styles.fill, styles.center]}>
        <ActivityIndicator color={BRAND.navy} />
      </View>
    );
  if (status === 'signedOut') return <SignInScreen standalone={standalone} />;
  return (
    <StandaloneContext.Provider value={!!standalone}>
      <Stack.Navigator screenOptions={isRTL() ? SCREEN_OPTIONS_RTL : SCREEN_OPTIONS}>
        <Stack.Screen name="Chats" component={ChatsScreen} />
        <Stack.Screen name="Chat" component={ChatScreen} />
        <Stack.Screen name="Info" component={InfoScreen} />
        <Stack.Screen name="Media" component={MediaScreen} />
        <Stack.Screen name="NewChat" component={NewChatScreen} />
        <Stack.Screen name="Broadcasts" component={BroadcastsScreen} />
        <Stack.Screen name="Broadcast" component={BroadcastScreen} />
        <Stack.Screen name="Diagnostics" component={DiagnosticsScreen} />
      </Stack.Navigator>
    </StandaloneContext.Provider>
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
});

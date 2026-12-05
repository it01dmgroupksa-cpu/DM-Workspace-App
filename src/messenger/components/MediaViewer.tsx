import React, {useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  StatusBar,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import {useVideoPlayer, VideoView} from 'expo-video';
import {WebView} from 'react-native-webview';
import {Gesture, GestureDetector, GestureHandlerRootView} from 'react-native-gesture-handler';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import type {FileInfo, Message} from '../types';
import {printFile, saveFile} from '../downloads';

// Saving or printing the open file, inside the app (downloads.ts), one at a time.
function FileActions({file}: {file: FileInfo}) {
  const [busy, setBusy] = useState<'save' | 'print' | null>(null);
  const video = /^video\//.test(file.mime || '');
  async function run(kind: 'save' | 'print') {
    setBusy(kind);
    try {
      await (kind === 'save' ? saveFile(file) : printFile(file));
    } catch (error: any) {
      Alert.alert(kind === 'save' ? 'Download' : 'Print', error?.message || 'Try again.');
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      {!video ? (
        <Pressable
          onPress={() => run('print')}
          disabled={!!busy}
          accessibilityLabel="Print"
          style={{padding: 8}}>
          {busy === 'print' ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Ionicons name="print-outline" size={22} color="#fff" />
          )}
        </Pressable>
      ) : null}
      <Pressable
        onPress={() => run('save')}
        disabled={!!busy}
        accessibilityLabel="Download"
        style={{padding: 8}}>
        {busy === 'save' ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Ionicons name="download-outline" size={22} color="#fff" />
        )}
      </Pressable>
    </>
  );
}

function Video({url}: {url: string}) {
  const player = useVideoPlayer({uri: url}, p => p.play());
  return (
    <VideoView
      player={player}
      style={styles.media}
      nativeControls
      contentFit="contain"
    />
  );
}

// A photo you can pinch to zoom (up to 6×), drag when zoomed, and double-tap to zoom in or back out.
function ZoomableImage({url}: {url: string}) {
  const scale = useSharedValue(1);
  const saved = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const reset = () => {
    'worklet';
    scale.value = withTiming(1);
    saved.value = 1;
    x.value = withTiming(0);
    y.value = withTiming(0);
  };
  const pinch = Gesture.Pinch()
    .onUpdate(e => {
      scale.value = Math.min(6, Math.max(1, saved.value * e.scale));
    })
    .onEnd(() => {
      if (scale.value <= 1.01) reset();
      else saved.value = scale.value;
    });
  const pan = Gesture.Pan()
    .averageTouches(true)
    .onStart(() => {
      startX.value = x.value;
      startY.value = y.value;
    })
    .onUpdate(e => {
      if (scale.value <= 1) return;
      x.value = startX.value + e.translationX;
      y.value = startY.value + e.translationY;
    });
  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      if (scale.value > 1) reset();
      else {
        scale.value = withTiming(2.5);
        saved.value = 2.5;
      }
    });
  const style = useAnimatedStyle(() => ({
    transform: [{translateX: x.value}, {translateY: y.value}, {scale: scale.value}],
  }));
  return (
    <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, doubleTap)}>
      <Animated.Image source={{uri: url}} style={[styles.media, style]} resizeMode="contain" />
    </GestureDetector>
  );
}

// The panel's PDF viewer for this file (same signed link, with /view): zoom, page by page, no download button.
export function pdfViewerUrl(url: string) {
  const [path, query] = url.split('?');
  return `${path}/view${query ? '?' + query : ''}`;
}
function Pdf({url}: {url: string}) {
  const [loading, setLoading] = useState(true);
  // A long PDF can make iOS or Android end the page's process (memory): it showed a blank page
  // that never came back. The viewer opens again instead.
  const [attempt, setAttempt] = useState(0);
  const again = () => {
    setLoading(true);
    setAttempt(a => a + 1);
  };
  return (
    <View style={styles.media}>
      <WebView
        key={attempt}
        onContentProcessDidTerminate={again}
        onRenderProcessGone={again}
        source={{uri: pdfViewerUrl(url)}}
        style={styles.web}
        onLoadEnd={() => setLoading(false)}
        originWhitelist={['https://*']}
        setSupportMultipleWindows={false}
        allowsLinkPreview={false}
        allowFileAccess={false}
        // The viewer pinches inside the page; the WebView itself does not zoom.
        scalesPageToFit={false}
        bounces={false}
      />
      {loading ? (
        <ActivityIndicator style={StyleSheet.absoluteFill} color="#fff" size="large" />
      ) : null}
    </View>
  );
}

// Full-screen photo, video or PDF with a Back button; Android's back button closes it too. The download
// button shows only when the panel allows saving this file.
export function MediaViewer({
  message,
  from,
  onClose,
}: {
  message: Message | null;
  from: string;
  onClose: () => void;
}) {
  const f = message?.file;
  const pdf = f?.mime === 'application/pdf';
  // Measured by the app's screen, not inside the Modal: on iPhone a Modal is its own window and
  // its safe area could come out as nothing, putting Back under the status bar or Dynamic Island
  // where it can't be pressed.
  const insets = useSafeAreaInsets();
  const edges = {
    paddingTop: Math.max(insets.top, Platform.OS === 'ios' ? 20 : 0),
    paddingBottom: insets.bottom,
    paddingLeft: insets.left,
    paddingRight: insets.right,
  };
  return (
    <Modal
      visible={!!f?.url}
      animationType="fade"
      onRequestClose={onClose}
      // Edge to edge, as on WhatsApp; SafeAreaView keeps the bar clear of the notch and status bar.
      presentationStyle="fullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'landscape']}>
      <GestureHandlerRootView style={{flex: 1}}>
        <StatusBar barStyle="light-content" />
        <View style={[styles.root, edges]}>
          <View style={styles.bar}>
            <Pressable
              onPress={onClose}
              style={styles.back}
              accessibilityLabel="Back">
              <Ionicons name="chevron-back" size={22} color="#fff" />
              <Text style={styles.backText}>Back</Text>
            </Pressable>
            <View style={{flex: 1}}>
              <Text style={styles.from} numberOfLines={1}>
                {from}
              </Text>
              <Text style={styles.name} numberOfLines={1}>
                {f?.name}
              </Text>
            </View>
            {f?.url && f.canDownload !== false ? <FileActions file={f} /> : null}
          </View>
          <View style={styles.stage}>
            {f?.url && pdf ? (
              <Pdf url={f.url} />
            ) : f?.url && /^video\//.test(f.mime || '') ? (
              <Video url={f.url} />
            ) : f?.url ? (
              <ZoomableImage key={f.url} url={f.url} />
            ) : null}
          </View>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}
const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b141a'},
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    paddingRight: 12,
    paddingLeft: 4,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  backText: {color: '#fff', fontWeight: '600'},
  from: {color: '#fff', fontWeight: '600'},
  name: {color: '#aebac1', fontSize: 12},
  stage: {flex: 1, overflow: 'hidden'},
  media: {flex: 1, width: '100%'},
  web: {flex: 1, backgroundColor: '#525659'},
});

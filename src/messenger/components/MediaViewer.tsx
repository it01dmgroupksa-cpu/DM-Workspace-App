import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  type ImageStyle,
  Modal,
  Platform,
  StatusBar,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {useScreenInsets} from '../screenInsets';
import {Ionicons} from '@expo/vector-icons';
import {useVideoPlayer, VideoView} from 'expo-video';
import {WebView} from 'react-native-webview';
import {Gesture, GestureDetector, GestureHandlerRootView} from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  type AnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import {scheduleOnRN} from 'react-native-worklets';
import type {FileInfo, Message} from '../types';
import {canShareFiles, printFile, saveFile, shareFile} from '../downloads';
import {clock, dayLabel, personOf, time} from '../format';
import {
  appendOlder,
  cursorOf,
  fetchMedia,
  freshFileOf,
  inGallery,
  isVideo,
  notAvailable,
  snapTarget,
  type Cursor,
  type MediaFile,
} from '../media';
import {useMessenger} from '../store';
import {dirStyle, mirror, t, type StringKey} from '../i18n';

// Sharing, saving or printing the open file, inside the app (downloads.ts), one at a time.
type FileAction = 'share' | 'save' | 'print';
const ACTION_LABEL: Record<FileAction, StringKey> = {share: 'viewer.share', save: 'viewer.download', print: 'viewer.print'};
function FileActions({file}: {file: FileInfo}) {
  const [busy, setBusy] = useState<FileAction | null>(null);
  const video = /^video\//.test(file.mime || '');
  async function run(kind: FileAction) {
    setBusy(kind);
    try {
      await (kind === 'share' ? shareFile(file) : kind === 'save' ? saveFile(file) : printFile(file));
    } catch (error: any) {
      Alert.alert(t(ACTION_LABEL[kind]), error?.message || t('agent.try.again'));
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      {canShareFiles() ? (
        <Pressable
          onPress={() => run('share')}
          disabled={!!busy}
          accessibilityLabel={t('viewer.share')}
          style={{padding: 8}}>
          {busy === 'share' ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Ionicons name="share-social-outline" size={22} color="#fff" />
          )}
        </Pressable>
      ) : null}
      {!video ? (
        <Pressable
          onPress={() => run('print')}
          disabled={!!busy}
          accessibilityLabel={t('viewer.print')}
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
        accessibilityLabel={t('viewer.download')}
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
// For a picture opened on its own (a delivery card's photo too); the gallery zooms its own pages.
export function ZoomableImage({url, onLoad, onError}: {url: string; onLoad?: () => void; onError?: () => void}) {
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
      <Animated.Image source={{uri: url}} style={[styles.media, style]} resizeMode="contain" onLoad={onLoad} onError={onError} />
    </GestureDetector>
  );
}

// The panel's PDF viewer for this file (same signed link, with /view): zoom, page by page, no download button.
export function pdfViewerUrl(url: string) {
  const [path, query] = url.split('?');
  return `${path}/view${query ? '?' + query : ''}`;
}
// `page`: the viewer page with the PDF already in it (an approval card's ERP PDF; see
// loadErpPdfViewer in downloads.ts) instead of a chat file's link.
export function Pdf({url, page}: {url?: string; page?: {html: string; baseUrl: string}}) {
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
        source={page ?? {uri: pdfViewerUrl(url ?? '')}}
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

export type ViewerActions = {
  // Each closes the viewer first (the caller does), except Forward, whose picker opens over it.
  onReply?: (m: Message) => void;
  onForward?: (m: Message) => void;
  onGoTo?: (m: Message) => void;
};

// Full-screen photo, video or PDF with a Back button; Android's back button closes it too.
// A photo or video opens in a gallery of the chat's photos and videos (see Gallery); a PDF
// opens on its own, with its download and print buttons when the panel allows saving it.
export function MediaViewer({
  start,
  items,
  latest,
  total,
  overlay,
  onClose,
  ...actions
}: {
  // The tapped message; null while the viewer is closed.
  start: Message | null;
  // The chat's photos and videos around it, oldest first (the chat's order).
  items?: Message[];
  // `items` ends with the chat's newest photo or video, so "n of N" can be counted.
  latest?: boolean;
  // How many photos and videos the chat has, when the caller already knows.
  total?: number;
  // Shown inside the viewer's own window: the Forward picker, which can't open over it otherwise.
  overlay?: React.ReactNode;
  onClose: () => void;
} & ViewerActions) {
  const f = start?.file;
  // The phone's real insets (see screenInsets): Messenger's own measure can say the top is
  // clear when it isn't, putting Back under the Dynamic Island where it can't be pressed.
  const insets = useScreenInsets();
  const edges = {
    paddingTop: insets.top,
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
        <View style={[styles.root, edges, dirStyle()]}>
          {start && f?.url ? (
            inGallery(start) ? (
              <Gallery
                key={start.id}
                start={start}
                items={items}
                latest={latest}
                total={total}
                onClose={onClose}
                {...actions}
              />
            ) : (
              <Single m={start} onClose={onClose} />
            )
          ) : null}
        </View>
        {overlay}
      </GestureHandlerRootView>
    </Modal>
  );
}

function useFrom(m: Message) {
  const {messenger} = useMessenger();
  return m.sender === messenger.me ? t('you') : personOf(messenger.people, m.sender).name;
}
function BackButton({onPress}: {onPress: () => void}) {
  return (
    <Pressable onPress={onPress} style={styles.back} accessibilityLabel={t('back')}>
      <Ionicons name="chevron-back" size={22} color="#fff" style={mirror()} />
      <Text style={styles.backText}>{t('back')}</Text>
    </Pressable>
  );
}

// A PDF (or anything else Bubble hands over) on its own, as before the gallery.
function Single({m, onClose}: {m: Message; onClose: () => void}) {
  const f = m.file!;
  const from = useFrom(m);
  return (
    <>
      <View style={styles.bar}>
        <BackButton onPress={onClose} />
        <View style={{flex: 1}}>
          <Text style={styles.from} numberOfLines={1}>
            {from}
          </Text>
          <Text style={styles.name} numberOfLines={1}>
            {f.name}
          </Text>
        </View>
        {f.url && f.canDownload !== false ? <FileActions file={f} /> : null}
      </View>
      <View style={styles.stage}>
        {f.mime === 'application/pdf' ? (
          <Pdf url={f.url!} />
        ) : isVideo(f) ? (
          <Video url={f.url!} />
        ) : (
          <ZoomableImage key={f.url} url={f.url!} />
        )}
      </View>
    </>
  );
}

// On a video, the bottom of the screen holds the player's own controls (its seek bar): a swipe
// that starts there is left to them.
const VIDEO_CONTROLS = 120;

// The chat's photos and videos, one screen each, swiped left and right as in WhatsApp: older to
// the left. Pages are kept newest first, so older ones loaded at the end never move the page on
// screen; page k sits k screen widths to the left and the strip slides by whole widths. Only the
// page on screen zooms; a swipe turns the page only while it isn't zoomed.
function Gallery({
  start,
  items,
  latest,
  total,
  onClose,
  onReply,
  onForward,
  onGoTo,
}: {
  start: Message;
  items?: Message[];
  latest?: boolean;
  total?: number;
  onClose: () => void;
} & ViewerActions) {
  const {messenger} = useMessenger();
  const me = messenger.me;
  const conversationId = start.conversationId;
  const {width} = useWindowDimensions();
  // Messages from people I blocked are hidden here as in the chat.
  const shown = useCallback(
    (m: Message) => inGallery(m) && !(m.sender !== me && messenger.isBlocked(m.sender)),
    [me, messenger],
  );
  const [initial] = useState(() => {
    const list = (items || []).filter(shown).reverse();
    const at = list.findIndex(m => m.id === start.id);
    const anchored = !!latest && at >= 0;
    return at >= 0
      ? {pages: list, index: at, anchored, skipped: list.length < (items || []).filter(inGallery).length}
      : {pages: [start], index: 0, anchored: false, skipped: false};
  });
  const [pages, setPages] = useState(initial.pages);
  const [index, setIndex] = useState(initial.index);
  const [known, setKnown] = useState(initial.anchored ? total : undefined);
  const [skipped, setSkipped] = useState(initial.skipped);
  const [loading, setLoading] = useState(false);
  const m = pages[index] || start;
  const f = m.file as MediaFile;
  const videoNow = isVideo(f);

  // ---- loading older pages: messages.media, or the chat's own pages on an older panel ----
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const next = useRef<{cursor: Cursor | null; more: boolean; thread: boolean}>({
    cursor: null,
    more: true,
    thread: false,
  });
  const loadOlder = useCallback(async () => {
    if (loading || !next.current.more) return;
    setLoading(true);
    try {
      let found: Message[] = [];
      if (!next.current.thread)
        try {
          const list = pagesRef.current;
          const page = await fetchMedia(messenger.people, conversationId, 'media', {
            before: next.current.cursor || cursorOf(list[list.length - 1]),
          });
          found = page.messages;
          next.current.cursor = page.cursor;
          next.current.more = page.more && !!page.cursor;
        } catch (error) {
          if (!notAvailable(error)) throw error;
          next.current.thread = true;
        }
      if (next.current.thread) {
        const th = messenger.thread(conversationId);
        if (!th.more || !(await messenger.loadMessages(conversationId, 'older')))
          next.current.more = false;
        found = messenger.thread(conversationId).list;
      }
      const usable = found.filter(inGallery);
      const kept = usable.filter(shown);
      if (kept.length < usable.length) setSkipped(true);
      setPages(p => appendOlder(p, kept));
    } catch {
      // No connection: what is loaded stays swipeable; opening the viewer again retries.
      next.current.more = false;
    } finally {
      setLoading(false);
    }
  }, [loading, messenger, conversationId, shown]);
  useEffect(() => {
    if (index >= pages.length - 3) loadOlder();
  }, [index, pages.length, loadOlder]);
  // "n of N" needs the chat's count; one small request when the caller didn't have it.
  useEffect(() => {
    if (!initial.anchored || total !== undefined) return;
    let live = true;
    fetchMedia(messenger.people, conversationId, 'media', {limit: 1})
      .then(page => live && page.counts && setKnown(page.counts.media))
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const n = known !== undefined && initial.anchored && !skipped ? known - index : 0;

  // A link that ran out (signed for an hour) is signed again once, where the app can.
  const refreshed = useRef(new Set<string>());
  const refresh = useCallback(
    (broken: Message) => {
      const fresh = freshFileOf(messenger);
      if (!fresh || refreshed.current.has(broken.id)) return;
      refreshed.current.add(broken.id);
      fresh(broken)
        .then(file =>
          setPages(p => p.map(x => (x.id === broken.id ? {...x, file: {...x.file, ...file}} : x))),
        )
        .catch(() => {});
    },
    [messenger],
  );

  // ---- the strip and the zoom of the page on screen ----
  const pos = useSharedValue(initial.index * width);
  const base = useSharedValue(0);
  const W = useSharedValue(width);
  const cur = useSharedValue(initial.index);
  const count = useSharedValue(initial.pages.length);
  const video = useSharedValue(videoNow);
  const stageH = useSharedValue(0);
  const scale = useSharedValue(1);
  const saved = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const pinched = useSharedValue(false);
  useEffect(() => {
    count.value = pages.length;
  }, [pages.length, count]);
  useEffect(() => {
    video.value = videoNow;
  }, [videoNow, video]);
  // Turned sideways: the same page, at the new width.
  useEffect(() => {
    W.value = width;
    pos.value = cur.value * width;
  }, [width, W, pos, cur]);

  const gesture = useMemo(() => {
    const reset = () => {
      'worklet';
      scale.value = withTiming(1);
      saved.value = 1;
      x.value = withTiming(0);
      y.value = withTiming(0);
    };
    const pinch = Gesture.Pinch()
      .onStart(() => {
        pinched.value = true;
      })
      .onUpdate(e => {
        if (video.value) return;
        scale.value = Math.min(6, Math.max(1, saved.value * e.scale));
      })
      .onEnd(() => {
        if (scale.value <= 1.01) reset();
        else saved.value = scale.value;
      });
    const pan = Gesture.Pan()
      .averageTouches(true)
      .onTouchesDown((e, state) => {
        const touch = e.allTouches[0];
        if (video.value && touch && touch.y > stageH.value - VIDEO_CONTROLS) state.fail();
      })
      .onBegin(() => {
        pinched.value = false;
      })
      .onStart(() => {
        startX.value = x.value;
        startY.value = y.value;
        base.value = pos.value;
      })
      .onUpdate(e => {
        if (scale.value > 1) {
          x.value = startX.value + e.translationX;
          y.value = startY.value + e.translationY;
          return;
        }
        if (pinched.value) return;
        // Past the first or last page the strip gives a little and springs back.
        const k = cur.value;
        const edge =
          (e.translationX > 0 && k >= count.value - 1) || (e.translationX < 0 && k <= 0);
        pos.value = base.value + (edge ? e.translationX * 0.3 : e.translationX);
      })
      .onEnd(e => {
        if (scale.value > 1) return;
        const k = cur.value;
        const target = pinched.value
          ? k
          : snapTarget(k, count.value, e.translationX, e.velocityX, W.value);
        pos.value = withTiming(target * W.value, {duration: 220});
        if (target !== k) {
          cur.value = target;
          scheduleOnRN(setIndex, target);
        }
      });
    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .enabled(!videoNow)
      .onEnd(() => {
        if (scale.value > 1) reset();
        else {
          scale.value = withTiming(2.5);
          saved.value = 2.5;
        }
      });
    return Gesture.Simultaneous(pinch, pan, doubleTap);
    // Shared values are stable; only whether the page is a video changes the gestures.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoNow]);
  const strip = useAnimatedStyle(() => ({transform: [{translateX: pos.value}]}));
  const zoom = useAnimatedStyle<ImageStyle>(() => ({
    transform: [{translateX: x.value}, {translateY: y.value}, {scale: scale.value}],
  }));

  const from = useFrom(m);
  const caption = m.body?.trim();
  const around = [index - 1, index, index + 1].filter(k => k >= 0 && k < pages.length);
  return (
    <>
      <View style={styles.bar}>
        <BackButton onPress={onClose} />
        <View style={{flex: 1}}>
          <Text style={styles.from} numberOfLines={1}>
            {from}
          </Text>
          <Text style={styles.name} numberOfLines={1}>
            {dayLabel(m.createdAt)}, {time(m.createdAt)}
          </Text>
        </View>
        {n >= 1 && n <= known! ? (
          <Text style={styles.count}>
            {t('x.of.y', {i: n, n: known!})}
          </Text>
        ) : loading && index === pages.length - 1 ? (
          <ActivityIndicator color="#fff" style={{marginEnd: 8}} />
        ) : null}
      </View>
      <GestureDetector gesture={gesture}>
        <View
          style={styles.stage}
          collapsable={false}
          onLayout={e => {
            stageH.value = e.nativeEvent.layout.height;
          }}>
          <Animated.View style={[StyleSheet.absoluteFill, strip]}>
            {around.map(k => (
              <Page
                key={pages[k].id}
                m={pages[k]}
                k={k}
                width={width}
                active={k === index}
                zoom={k === index ? zoom : undefined}
                onBroken={refresh}
              />
            ))}
          </Animated.View>
          {caption ? (
            <View
              pointerEvents="none"
              style={[styles.caption, videoNow && {bottom: VIDEO_CONTROLS}]}>
              <Text style={styles.captionText} numberOfLines={6}>
                {caption}
              </Text>
            </View>
          ) : null}
        </View>
      </GestureDetector>
      <Actions m={m} onReply={onReply} onForward={onForward} onGoTo={onGoTo} />
    </>
  );
}

const Page = React.memo(function Page({
  m,
  k,
  width,
  active,
  zoom,
  onBroken,
}: {
  m: Message;
  k: number;
  width: number;
  active: boolean;
  zoom?: AnimatedStyle<ImageStyle>;
  onBroken: (m: Message) => void;
}) {
  const f = m.file as MediaFile;
  const [loaded, setLoaded] = useState(false);
  return (
    <View style={[styles.page, {width, transform: [{translateX: -k * width}]}]}>
      {isVideo(f) ? (
        // Only the page on screen plays; swiping away ends the player, which stops the video.
        active ? (
          <Video url={f.url!} />
        ) : (
          <View style={styles.poster}>
            {f.thumbnail ? (
              <Image source={{uri: f.thumbnail}} style={StyleSheet.absoluteFill} resizeMode="contain" />
            ) : null}
            <Ionicons name="play-circle" size={64} color="#fff" />
            {f.duration ? <Text style={styles.name}>{clock(f.duration)}</Text> : null}
          </View>
        )
      ) : (
        <>
          {!loaded ? <ActivityIndicator style={StyleSheet.absoluteFill} color="#fff" /> : null}
          <Animated.Image
            source={{uri: f.url}}
            style={[styles.media, zoom]}
            resizeMode="contain"
            onLoad={() => setLoaded(true)}
            onError={() => onBroken(m)}
          />
        </>
      )}
    </View>
  );
});

// Reply, Forward, Save (Share on iPhone, where saving goes through the share sheet) and Go to message.
function Actions({
  m,
  onReply,
  onForward,
  onGoTo,
}: {m: Message} & ViewerActions) {
  const {messenger} = useMessenger();
  const [saving, setSaving] = useState(false);
  const f = m.file!;
  async function save() {
    setSaving(true);
    try {
      await saveFile(f);
    } catch (error: any) {
      // The link may have run out while the viewer was open: sign it again and try once more.
      const fresh = freshFileOf(messenger);
      try {
        if (!fresh) throw error;
        await saveFile({...f, ...(await fresh(m))});
      } catch (again: any) {
        Alert.alert(t('viewer.download'), again?.message || t('agent.try.again'));
      }
    } finally {
      setSaving(false);
    }
  }
  const button = (
    label: string,
    icon: keyof typeof Ionicons.glyphMap,
    onPress: () => void,
    busy = false,
  ) => (
    <Pressable
      key={label}
      style={styles.action}
      onPress={onPress}
      disabled={busy}
      accessibilityLabel={label}>
      {busy ? (
        <ActivityIndicator color="#fff" style={{height: 24}} />
      ) : (
        <Ionicons name={icon} size={24} color="#fff" style={icon.startsWith('arrow') ? mirror() : undefined} />
      )}
      <Text style={styles.actionText}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={styles.actions}>
      {onReply ? button(t('reply'), 'arrow-undo-outline', () => onReply(m)) : null}
      {onForward ? button(t('forward'), 'arrow-redo-outline', () => onForward(m)) : null}
      {f.canDownload !== false
        ? Platform.OS === 'ios'
          ? button(t('viewer.share'), 'share-outline', save, saving)
          : button(t('save'), 'download-outline', save, saving)
        : null}
      {onGoTo ? button(t('viewer.go.to'), 'chatbubble-ellipses-outline', () => onGoTo(m)) : null}
    </View>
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
    paddingEnd: 12,
    paddingStart: 4,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  backText: {color: '#fff', fontWeight: '600'},
  from: {color: '#fff', fontWeight: '600'},
  name: {color: '#aebac1', fontSize: 12},
  count: {color: '#aebac1', fontSize: 13, marginEnd: 8},
  stage: {flex: 1, overflow: 'hidden'},
  page: {position: 'absolute', top: 0, bottom: 0, left: 0, justifyContent: 'center'},
  media: {flex: 1, width: '100%'},
  poster: {flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6},
  web: {flex: 1, backgroundColor: '#525659'},
  caption: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: 'rgba(11,20,26,0.6)',
  },
  captionText: {color: '#fff', fontSize: 15, lineHeight: 20},
  actions: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.15)',
  },
  action: {alignItems: 'center', gap: 3, minWidth: 64, paddingVertical: 2},
  actionText: {color: '#fff', fontSize: 12},
});

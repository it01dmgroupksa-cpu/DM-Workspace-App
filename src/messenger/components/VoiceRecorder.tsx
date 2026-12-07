import React, {
  forwardRef,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  Linking,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  Vibration,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {NavigationContext} from '@react-navigation/native';
import {useAudioPlayer, useAudioPlayerStatus} from 'expo-audio';
import {BRAND} from '../config';
import {clock} from '../format';
import {close as stopVoice} from '../voice';
import {
  CANCEL_DX,
  IDLE,
  LOCK_DY,
  MAX_SECONDS,
  MIN_SECONDS,
  active,
  draftFor,
  dropDraft,
  recordingNow,
  saveDraft,
  squeeze,
  step,
  voiceName,
  warning,
  type Draft,
  type RecEffect,
  type RecEvent,
  type RecState,
} from '../recorder';
import * as mic from '../recording';
import type {PickedFile} from './Composer';
import {Waveform, levelOf} from './Waveform';
import {fromStart, mirror, startSign, t} from '../i18n';

// The composer's microphone, as in WhatsApp (the rules are in recorder.ts): hold to record,
// let go to send, slide toward the start to cancel (left in English, right in Arabic), slide
// up to lock; locked, stop to listen first.
// Leaving the chat keeps the recording as the chat's draft; it is never sent by leaving.
// With a screen reader on, a tap starts the locked (hands-free) recording instead.
//
// It sits in the composer's row: `children` (the message box) shows while idle, the
// recording bar takes its place while recording.

export type VoiceRecorderHandle = {
  // Recording now (the microphone is open).
  recording: () => boolean;
  // Leaving the chat: stop and keep the recording as a draft. Never sends.
  leave: () => void;
};

type Props = {
  conversationId: string;
  inCall: boolean;
  // The microphone shows (nothing typed); otherwise the composer shows its send button.
  showMic: boolean;
  onFiles: (files: PickedFile[], voice: boolean, conversationId: string) => void;
  // Recording or a draft shows: the composer hides what sits above it (sticker tray, chips).
  onActiveChange?: (active: boolean) => void;
  children: React.ReactNode;
};

const BARS = 32;
const DRAFT_BARS = 40;
const quiet = () => Array(BARS).fill(0.08) as number[];

function tick() {
  // A short tick on Android. iPhone's Vibration is a long buzz, so nothing there.
  if (Platform.OS === 'android') Vibration.vibrate(25);
}
function denied() {
  Alert.alert(t('microphone'), t('microphone.off'), [
    {text: t('not.now'), style: 'cancel'},
    {text: t('open.settings'), onPress: () => Linking.openSettings().catch(() => {})},
  ]);
}

export const VoiceRecorder = forwardRef<VoiceRecorderHandle, Props>(function VoiceRecorder(
  {conversationId, inCall, showMic, onFiles, onActiveChange, children},
  ref,
) {
  const [state, setState] = useState<RecState>(() => {
    const draft = draftFor(conversationId);
    return draft ? {phase: 'preview', chat: conversationId, draft} : IDLE;
  });
  const stateRef = useRef(state);
  const live = useRef(true);
  const latest = useRef({conversationId, onFiles, inCall});
  latest.current = {conversationId, onFiles, inCall};
  const screenReader = useRef(false);
  const [levels, setLevels] = useState(quiet);
  // Every reading, for the draft's waveform.
  const history = useRef<number[]>([]);
  // Time recorded by the clock, in case the recorder's own count lags.
  const wall = useRef({since: 0, before: 0});
  const wallSeconds = () =>
    (wall.current.before + (wall.current.since ? Date.now() - wall.current.since : 0)) / 1000;
  const drag = useRef(new Animated.ValueXY()).current;

  function fire(e: RecEvent) {
    const next = step(stateRef.current, e);
    stateRef.current = next.state;
    if (live.current) setState(next.state);
    next.effects.forEach(run);
  }
  const fireRef = useRef(fire);
  fireRef.current = fire;

  function run(effect: RecEffect) {
    switch (effect.type) {
      case 'start':
        history.current = [];
        wall.current = {since: 0, before: 0};
        setLevels(quiet());
        drag.setValue({x: 0, y: 0});
        mic.begin().then(result => {
          if (result === 'recording') {
            wall.current = {since: Date.now(), before: 0};
            return fireRef.current({type: 'started'});
          }
          fireRef.current({type: 'failed', granted: result === 'granted'});
          if (result === 'denied') denied();
          if (result === 'error') Alert.alert(t('microphone'), t('recording.failed'));
        });
        return;
      case 'tick':
        return tick();
      case 'discard':
        mic.abort();
        return;
      case 'pause':
        wall.current = {since: 0, before: wallSeconds() * 1000};
        mic.pause();
        return;
      case 'resume':
        wall.current = {...wall.current, since: Date.now()};
        mic.resume();
        return;
      case 'send': {
        const chat = effect.chat;
        const counted = wallSeconds();
        mic.finish().then(async done => {
          if (!done) return;
          if (Math.max(done.duration, counted) < MIN_SECONDS) {
            mic.remove(done.uri);
            return fireRef.current({type: 'short'});
          }
          const file = {
            uri: done.uri,
            name: voiceName(),
            mime: 'audio/mp4',
            size: await mic.sizeOf(done.uri),
          };
          latest.current.onFiles([file], true, chat);
        });
        return;
      }
      case 'keep': {
        const chat = effect.chat;
        const counted = wallSeconds();
        const shape = squeeze(history.current, DRAFT_BARS);
        mic.finish().then(done => {
          const duration = done ? done.duration || counted : 0;
          if (!done || duration < MIN_SECONDS) {
            if (done) mic.remove(done.uri);
            if (stateRef.current.phase === 'stopping') fireRef.current({type: 'failed'});
            return;
          }
          const draft: Draft = {chat, uri: done.uri, duration, levels: shape};
          saveDraft(draft);
          if (latest.current.conversationId === chat) fireRef.current({type: 'stopped', draft});
        });
        return;
      }
      case 'sendDraft': {
        const draft = effect.draft;
        dropDraft(draft.chat, draft);
        mic.sizeOf(draft.uri).then(size =>
          latest.current.onFiles(
            [{uri: draft.uri, name: voiceName(), mime: 'audio/mp4', size}],
            true,
            draft.chat,
          ),
        );
        return;
      }
      case 'deleteDraft':
        dropDraft(effect.draft.chat, effect.draft);
        mic.remove(effect.draft.uri);
        return;
    }
  }

  function restore() {
    const draft = draftFor(latest.current.conversationId);
    if (draft && stateRef.current.phase === 'idle') fireRef.current({type: 'restore', draft});
  }

  // The finger on the microphone.
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        if (latest.current.inCall) return Alert.alert(t('in.call'), t('in.call.no.voice'));
        fireRef.current({
          type: 'press',
          chat: latest.current.conversationId,
          now: Date.now(),
          screenReader: screenReader.current,
        });
      },
      onPanResponderMove: (_, g) => {
        if (stateRef.current.phase !== 'holding') return;
        // One way at a time: sliding to cancel doesn't also lift toward the lock. dx is
        // measured toward the start: negative is toward cancelling, in Arabic too.
        const along = g.dx * startSign();
        const left = Math.abs(g.dx) > Math.abs(g.dy);
        const dx = left ? Math.min(0, along) : 0;
        const dy = left ? 0 : Math.min(0, g.dy);
        drag.setValue({x: dx, y: dy});
        fireRef.current({type: 'move', dx, dy});
      },
      onPanResponderRelease: () => {
        drag.setValue({x: 0, y: 0});
        fireRef.current({type: 'release', now: Date.now()});
      },
      // Taken away by the system (not lifted): keep recording, hands-free.
      onPanResponderTerminate: () => {
        drag.setValue({x: 0, y: 0});
        fireRef.current({type: 'lock'});
      },
    }),
  ).current;
  // The screen reader's double tap.
  function accessiblePress() {
    if (latest.current.inCall) return Alert.alert(t('in.call'), t('in.call.no.voice'));
    fire({type: 'press', chat: conversationId, now: Date.now(), screenReader: true});
  }

  useImperativeHandle(ref, () => ({
    recording: () => recordingNow(stateRef.current),
    leave: () => fireRef.current({type: 'leave'}),
  }));

  // Reading the microphone: the time and a bar for the waveform, ~10 times a second.
  const paused = state.phase === 'locked' && state.paused;
  const reading = state.phase === 'holding' || (state.phase === 'locked' && !paused);
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => {
      const s = mic.status();
      const level = levelOf(s?.metering);
      history.current.push(level);
      setLevels(old => [...old.slice(1), level]);
      fireRef.current({
        type: 'progress',
        elapsed: Math.max(s?.elapsed || 0, wallSeconds()),
      });
    }, 100);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading]);

  // The hint for a tap that was too short goes away by itself.
  const hint = state.phase === 'idle' && state.hint;
  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => fireRef.current({type: 'hideHint'}), 2500);
    return () => clearTimeout(t);
  }, [hint]);

  const isActive = active(state);
  useEffect(() => {
    onActiveChange?.(isActive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]);

  useEffect(() => {
    AccessibilityInfo.isScreenReaderEnabled()
      .then(on => {
        screenReader.current = on;
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', on => {
      screenReader.current = on;
    });
    return () => sub.remove();
  }, []);

  // Leaving never sends: another screen on top, the app in the background, a call, another
  // chat, or the chat closing. The draft shows again on coming back. A locked (hands-free)
  // recording carries on with the screen locked or another app open, as on WhatsApp, where
  // the phone records in the background (recording.ts: not Android builds before 4).
  const navigation = useContext(NavigationContext);
  useEffect(() => {
    if (!navigation) return;
    const off = [
      navigation.addListener('blur', () => fireRef.current({type: 'leave'})),
      navigation.addListener('focus', restore),
    ];
    return () => off.forEach(fn => fn());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      const keeps =
        stateRef.current.phase === 'locked' && !!mic.recordsInBackground?.();
      if (next === 'background') {
        if (!keeps) fireRef.current({type: 'leave'});
      } else if (next === 'active' && !keeps) restore();
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (inCall) fireRef.current({type: 'leave'});
  }, [inCall]);
  const shownChat = useRef(conversationId);
  useEffect(() => {
    if (shownChat.current === conversationId) return;
    shownChat.current = conversationId;
    fireRef.current({type: 'chat', chat: conversationId}); // kept for its own chat
    restore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);
  useEffect(
    () => () => {
      live.current = false;
      fireRef.current({type: 'leave'});
    },
    [],
  );

  // ---------- what shows ----------
  if (state.phase === 'preview')
    return (
      <DraftBar
        key={state.draft.uri}
        draft={state.draft}
        onDelete={() => fire({type: 'delete'})}
        onSend={() => fire({type: 'send'})}
      />
    );
  if (state.phase === 'locked' || state.phase === 'stopping') {
    const stopping = state.phase === 'stopping';
    const left = warning(state);
    return (
      <View style={styles.card}>
        <View style={styles.cardTop}>
          <Dot still={paused || stopping} />
          <Text style={styles.time} accessibilityLabel={t('recording.at', {time: clock(state.elapsed)})}>
            {clock(state.elapsed)}
          </Text>
          <Waveform levels={levels} height={28} color={paused ? BRAND.muted : BRAND.danger} />
        </View>
        {left !== null ? <LimitNote left={left} /> : null}
        <View style={styles.cardBottom}>
          {stopping ? (
            <ActivityIndicator color={BRAND.accent} style={styles.spinner} />
          ) : (
            <>
              <Pressable
                onPress={() => fire({type: 'delete'})}
                style={styles.icon}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={t('recording.delete')}>
                <Ionicons name="trash-outline" size={24} color={BRAND.danger} />
              </Pressable>
              <Pressable
                onPress={() => fire({type: paused ? 'resume' : 'pause'})}
                style={styles.icon}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={paused ? t('recording.resume') : t('recording.pause')}>
                <Ionicons
                  name={paused ? 'mic' : 'pause'}
                  size={24}
                  color={paused ? BRAND.danger : BRAND.sub}
                />
              </Pressable>
              <Pressable
                onPress={() => fire({type: 'stop'})}
                style={styles.icon}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={t('recording.stop.listen')}>
                <Ionicons name="stop-circle-outline" size={26} color={BRAND.sub} />
              </Pressable>
              <Pressable
                onPress={() => fire({type: 'send'})}
                style={styles.sendButton}
                accessibilityRole="button"
                accessibilityLabel={t('voice.send')}>
                <Ionicons name="send" size={21} color="#fff" style={mirror()} />
              </Pressable>
            </>
          )}
        </View>
      </View>
    );
  }
  const holding = state.phase === 'holding';
  const starting = state.phase === 'starting';
  const left = holding ? warning(state) : null;
  // The cancel slide in screen x: leftward in English, rightward in Arabic.
  const sign = startSign();
  return (
    <>
      {holding ? (
        <View style={styles.bar}>
          <Dot />
          <Text style={styles.time}>{clock(state.elapsed)}</Text>
          {left !== null ? (
            <Text style={styles.warn}>{t('time.left', {time: clock(left)})}</Text>
          ) : null}
          <Animated.View
            style={[
              styles.slide,
              {
                opacity: drag.x.interpolate({
                  inputRange: [-CANCEL_DX, 0],
                  outputRange: [0.2, 1],
                  extrapolate: 'clamp',
                }),
                transform: [
                  {
                    translateX: drag.x.interpolate({
                      inputRange: [-CANCEL_DX, 0],
                      outputRange: [-CANCEL_DX * 0.6 * sign, 0],
                      extrapolate: 'clamp',
                    }),
                  },
                ],
              },
            ]}>
            <Ionicons name="chevron-back" size={16} color={BRAND.muted} style={mirror()} />
            <Text style={styles.slideText}>{t('slide.cancel')}</Text>
          </Animated.View>
        </View>
      ) : (
        children
      )}
      {showMic || holding || starting ? (
        <View style={styles.micWrap}>
          {holding ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.lock,
                {
                  opacity: drag.y.interpolate({
                    inputRange: [-LOCK_DY, 0],
                    outputRange: [0.4, 1],
                    extrapolate: 'clamp',
                  }),
                },
              ]}>
              <Ionicons name="lock-open-outline" size={20} color={BRAND.sub} />
              <Ionicons name="chevron-up" size={16} color={BRAND.muted} />
            </Animated.View>
          ) : null}
          {hint ? (
            <View style={styles.tip} pointerEvents="none" accessibilityLiveRegion="polite">
              <Text style={styles.tipText}>{t('hold.record')}</Text>
            </View>
          ) : null}
          <Animated.View
            {...pan.panHandlers}
            style={[
              styles.mic,
              {
                transform: [
                  {
                    translateX: drag.x.interpolate({
                      inputRange: [-CANCEL_DX, 0],
                      outputRange: [-CANCEL_DX * sign, 0],
                      extrapolate: 'clamp',
                    }),
                  },
                  {
                    translateY: drag.y.interpolate({
                      inputRange: [-LOCK_DY, 0],
                      outputRange: [-LOCK_DY, 0],
                      extrapolate: 'clamp',
                    }),
                  },
                  {scale: holding ? 1.35 : 1},
                ],
              },
            ]}
            accessible
            accessibilityRole="button"
            accessibilityLabel={t('voice.record')}
            accessibilityHint={holding ? t('recording.hint') : t('hold.record')}
            accessibilityActions={[{name: 'activate'}]}
            onAccessibilityAction={e => {
              if (e.nativeEvent.actionName === 'activate') accessiblePress();
            }}
            onAccessibilityTap={accessiblePress}>
            <Ionicons name="mic" size={21} color="#fff" />
          </Animated.View>
        </View>
      ) : null}
    </>
  );
});

// The recording's red dot, blinking while it records.
function Dot({still}: {still?: boolean}) {
  const blink = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (still) {
      blink.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(blink, {toValue: 0.2, duration: 500, useNativeDriver: true}),
        Animated.timing(blink, {toValue: 1, duration: 500, useNativeDriver: true}),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [blink, still]);
  return <Animated.View style={[styles.dot, {opacity: blink}]} />;
}

function LimitNote({left}: {left: number}) {
  return (
    <Text style={styles.limit} accessibilityLiveRegion="polite">
      {t('voice.limit', {n: MAX_SECONDS / 60, time: clock(left)})}
    </Text>
  );
}

// Listening before sending: play, pause, seek on the waveform; delete or send.
function DraftBar({
  draft,
  onDelete,
  onSend,
}: {
  draft: Draft;
  onDelete: () => void;
  onSend: () => void;
}) {
  const player = useAudioPlayer(draft.uri, {updateInterval: 100});
  const status = useAudioPlayerStatus(player);
  const [width, setWidth] = useState(1);
  const duration = status.duration > 0 ? status.duration : draft.duration;
  const position = status.currentTime || 0;
  const playing = status.playing;
  useEffect(() => {
    if (!status.didJustFinish) return;
    try {
      player.pause();
      player.seekTo(0).catch(() => {});
    } catch {
      /* released */
    }
  }, [status.didJustFinish, player]);
  async function toggle() {
    try {
      if (playing) return player.pause();
      await stopVoice(); // a voice note playing in the chat stops for this one
      if (duration && position >= duration - 0.05) await player.seekTo(0);
      player.play();
    } catch {
      /* released */
    }
  }
  return (
    <View style={styles.preview}>
      <Pressable
        onPress={onDelete}
        style={styles.icon}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t('voice.delete')}>
        <Ionicons name="trash-outline" size={23} color={BRAND.danger} />
      </Pressable>
      <View style={styles.previewPlayer}>
        <Pressable
          onPress={toggle}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={playing ? t('pause') : t('voice.listen')}>
          <Ionicons name={playing ? 'pause' : 'play'} size={24} color={BRAND.sub} />
        </Pressable>
        <Pressable
          style={styles.track}
          hitSlop={{top: 10, bottom: 10}}
          onLayout={e => setWidth(e.nativeEvent.layout.width)}
          accessibilityLabel={t('position')}
          onPress={e => {
            if (!duration) return;
            const at = fromStart(e.nativeEvent.locationX, width) * duration;
            player.seekTo(at).catch(() => {});
          }}>
          <Waveform
            levels={draft.levels}
            progress={duration ? Math.min(1, position / duration) : 0}
            height={26}
          />
        </Pressable>
        <Text style={styles.previewTime}>
          {clock(position > 0 && position < duration ? position : duration)}
        </Text>
      </View>
      <Pressable
        onPress={onSend}
        style={styles.sendButton}
        accessibilityRole="button"
        accessibilityLabel={t('voice.send')}>
        <Ionicons name="send" size={21} color="#fff" style={mirror()} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 24,
    paddingStart: 16,
    paddingEnd: 8,
    minHeight: 46,
    gap: 10,
    overflow: 'hidden',
  },
  dot: {width: 10, height: 10, borderRadius: 5, backgroundColor: BRAND.danger},
  time: {fontVariant: ['tabular-nums'], color: BRAND.text, fontSize: 16},
  warn: {color: BRAND.danger, fontSize: 13, fontWeight: '600'},
  slide: {flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end'},
  slideText: {color: BRAND.muted, fontSize: 14},
  micWrap: {width: 46, height: 46},
  mic: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lock: {
    position: 'absolute',
    bottom: 64,
    start: 5,
    width: 36,
    paddingVertical: 10,
    borderRadius: 18,
    backgroundColor: '#fff',
    alignItems: 'center',
    gap: 4,
    elevation: 3,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 4,
    shadowOffset: {width: 0, height: 1},
  },
  tip: {
    position: 'absolute',
    bottom: 54,
    end: 0,
    width: 240,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(17,27,33,0.9)',
  },
  tipText: {color: '#fff', fontSize: 14, textAlign: 'center'},
  card: {
    flex: 1,
    backgroundColor: '#fff',
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 6,
    gap: 6,
  },
  cardTop: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 30},
  cardBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 46,
  },
  limit: {color: BRAND.danger, fontSize: 13},
  spinner: {flex: 1, height: 46},
  icon: {padding: 10},
  sendButton: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  preview: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4},
  previewPlayer: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 24,
    paddingHorizontal: 12,
    minHeight: 46,
    gap: 10,
  },
  track: {flex: 1, height: 28, justifyContent: 'center'},
  previewTime: {color: BRAND.muted, fontSize: 13, fontVariant: ['tabular-nums']},
});

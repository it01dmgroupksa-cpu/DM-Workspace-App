import React, {useEffect, useMemo, useState} from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {clock} from '../format';
import type {Message} from '../types';
import {
  cycleRate,
  measure,
  playedByOthers,
  seek,
  setEarpiece,
  toggle,
  unplayed,
  useDuration,
  useVoiceFor,
} from '../voice';
import {Waveform, shapeFor} from './Waveform';
import {useBubbleSizes} from './bubbleSizes';
import {fromStart, t} from '../i18n';

// A voice note's bubble. The note plays in the app's one voice player (voice.ts), so it keeps
// playing when this bubble scrolls away; this only shows and controls it.
export function VoicePlayer({
  m,
  me,
  memberCount,
}: {
  m: Message;
  me: string;
  memberCount: number;
}) {
  const current = useVoiceFor(m.id);
  // From the screen and the system font size, so a large font doesn't squeeze the waveform.
  const {voice} = useBubbleSizes();
  const known = useDuration(m);
  const [width, setWidth] = useState(1);
  const bars = useMemo(() => shapeFor(m.id, 32), [m.id]);
  const url = m.file?.url;

  // An older note without its length: measured once it has stayed in view a moment (not
  // while flicking past), one note at a time.
  useEffect(() => {
    if (known || !url) return;
    let cancel = () => {};
    const t = setTimeout(() => {
      cancel = measure(m);
    }, 700);
    return () => {
      clearTimeout(t);
      cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.id, url, known]);

  const duration = current?.duration || known;
  const position = current?.position || 0;
  const playing = !!current?.playing;
  const progress = current && duration ? Math.min(1, position / duration) : 0;
  const mine = m.sender === me;
  const heard = mine ? playedByOthers(m, me, memberCount) : null;
  const fresh = unplayed(m, me);
  return (
    <View style={[styles.row, {width: voice}]}>
      <Pressable
        onPress={() => toggle(m)}
        style={({pressed}) => [styles.play, pressed && {opacity: 0.7}]}
        hitSlop={8}
        accessibilityLabel={playing ? t('pause') : t('voice.play')}>
        {current?.loading ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Ionicons
            name={current?.failed ? 'refresh' : playing ? 'pause' : 'play'}
            size={20}
            color="#fff"
          />
        )}
        {heard !== null ? (
          // My note: the microphone turns blue once it was played, as in WhatsApp.
          <View style={styles.mic}>
            <Ionicons
              name="mic"
              size={13}
              color={heard ? BRAND.read : BRAND.muted}
              accessibilityLabel={heard ? t('voice.played') : t('voice.not.played')}
            />
          </View>
        ) : null}
      </Pressable>
      <View style={styles.middle}>
        <Pressable
          style={styles.track}
          hitSlop={{top: 10, bottom: 10}}
          onLayout={e => setWidth(e.nativeEvent.layout.width)}
          onPress={e => seek(m, fromStart(e.nativeEvent.locationX, width))}>
          <Waveform levels={bars} progress={progress} height={26} />
        </Pressable>
        <View style={styles.under}>
          <Text style={[styles.time, current?.failed && {color: BRAND.danger}]}>
            {current?.failed
              ? t('voice.cant.play')
              : clock(position > 0 ? position : duration)}
          </Text>
          {fresh ? (
            <View style={styles.dot} accessibilityLabel={t('voice.not.played')} />
          ) : null}
        </View>
      </View>
      {current ? (
        <View style={styles.side}>
          <Pressable
            onPress={cycleRate}
            hitSlop={8}
            style={styles.rate}
            accessibilityLabel={t('playback.speed')}>
            <Text style={styles.rateText}>{current.rate}×</Text>
          </Pressable>
          <Pressable
            onPress={() => setEarpiece(!current.earpiece)}
            hitSlop={8}
            accessibilityLabel={
              current.earpiece ? t('play.speaker') : t('play.earpiece')
            }>
            <Ionicons
              name={current.earpiece ? 'ear' : 'volume-high'}
              size={18}
              color={current.earpiece ? BRAND.accent : BRAND.sub}
            />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 2,
  },
  play: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mic: {
    position: 'absolute',
    end: -4,
    bottom: -3,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  middle: {flex: 1},
  track: {height: 28, justifyContent: 'center'},
  under: {flexDirection: 'row', alignItems: 'center', gap: 6},
  time: {
    color: BRAND.muted,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  dot: {width: 8, height: 8, borderRadius: 4, backgroundColor: BRAND.accent},
  side: {alignItems: 'center', gap: 6},
  rate: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: '#e3e8eb',
  },
  rateText: {fontSize: 11.5, fontWeight: '600', color: BRAND.sub},
});

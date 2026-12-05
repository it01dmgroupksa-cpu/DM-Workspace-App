import React from 'react';
import {Image, Pressable, StyleSheet, Text, View, type ImageStyle, type StyleProp, type ViewStyle} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {useMessengerActions} from '../store';
import type {FileInfo, Message} from '../types';
import {t} from '../i18n';

// A picture from the panel in a chat: a photo, or a video's poster frame. Links expire, so a
// picture that fails to load asks the store for a fresh link and tries once more by itself;
// if that fails too it shows "Tap to retry" instead of staying grey forever.
export function ChatImage({
  m,
  pick,
  style,
  boxStyle,
  resizeMode,
  fallback,
}: {
  m: Message;
  // Which link of the file to show (url for a photo, thumbnail for a video).
  pick: (file: FileInfo) => string | undefined;
  style: StyleProp<ImageStyle>;
  boxStyle?: StyleProp<ViewStyle>;
  resizeMode?: 'cover' | 'contain';
  // Shown instead of the retry button when there is no picture to retry (a video's dark box).
  fallback?: React.ReactNode;
}) {
  const messenger = useMessengerActions();
  const given = m.file ? pick(m.file) : undefined;
  const [uri, setUri] = React.useState(given);
  const [attempt, setAttempt] = React.useState(0);
  const [failed, setFailed] = React.useState(false);
  const retried = React.useRef(false);
  // A fresh link from the store (a refresh, a live update) replaces the one shown.
  React.useEffect(() => {
    setUri(given);
    setFailed(false);
    retried.current = false;
  }, [given]);
  const reload = React.useCallback(async () => {
    const file = messenger ? await messenger.freshFile(m, {force: true}).catch(() => m.file) : m.file;
    const next = file ? pick(file) : undefined;
    // The same link again (it may not have expired: the network failed): load it anew.
    const same = next && next === uri?.replace(/[?&]retry=\d+$/, '');
    setUri(same ? `${next}${next.includes('?') ? '&' : '?'}retry=${attempt + 1}` : next);
    setAttempt(a => a + 1);
  }, [messenger, m, pick, uri, attempt]);
  const onError = React.useCallback(() => {
    if (retried.current) return setFailed(true);
    retried.current = true;
    reload();
  }, [reload]);
  if (!uri) return <>{fallback}</>;
  return (
    <View style={boxStyle}>
      <Image key={attempt} source={{uri}} style={style} resizeMode={resizeMode} onError={onError} />
      {failed ? (
        fallback ? (
          <View style={StyleSheet.absoluteFill}>{fallback}</View>
        ) : (
          <View style={styles.shade}>
            <Pressable
              accessibilityLabel={t('retry')}
              style={styles.retry}
              onPress={() => {
                setFailed(false);
                reload();
              }}>
              <Ionicons name="refresh" size={18} color="#fff" />
              <Text style={styles.retryText}>{t('image.tap.retry')}</Text>
            </Pressable>
          </View>
        )
      ) : null}
    </View>
  );
}

// A video's or voice note's length as a clock: 0:07, 3:25, 1:02:03.
export function mediaLength(seconds?: number) {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.max(1, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const styles = StyleSheet.create({
  shade: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.15)',
  },
  retry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 20,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  retryText: {color: '#fff', fontWeight: '700', fontSize: 14},
});

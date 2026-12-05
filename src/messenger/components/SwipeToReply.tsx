import React, {useMemo, useRef} from 'react';
import {Platform, StyleSheet, Vibration, View} from 'react-native';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import {scheduleOnRN} from 'react-native-worklets';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';

// Past this far, letting go starts a reply.
const THRESHOLD = 64;
// Beyond the threshold the message only follows the finger a little, up to this.
const MAX = 96;
// A drag starting this close to the left edge is Android's back swipe, not a reply.
const EDGE = 24;

// Swipe a message right to reply, as on WhatsApp: the message follows the finger, a reply
// arrow grows in on its left, a light buzz (Android) says letting go will reply, and it
// springs back. Only a clearly rightward drag counts, so scrolling the chat, holding for
// the menu and tapping photos and links work as before. Runs on the UI thread.
export function SwipeToReply({
  onReply,
  enabled = true,
  children,
}: {
  onReply: () => void;
  // Off while messages are being selected: the row stays, the swipe does nothing.
  enabled?: boolean;
  children: React.ReactNode;
}) {
  const x = useSharedValue(0);
  const armed = useSharedValue(false);
  // The gesture is made once; it calls whichever onReply the latest render gave.
  const latest = useRef(onReply);
  latest.current = onReply;
  const {reply, buzz} = useRef({
    reply: () => latest.current(),
    // iPhone has no haptics from JavaScript without expo-haptics (a native module).
    buzz: () => Platform.OS === 'android' && Vibration.vibrate(12),
  }).current;

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .activeOffsetX(12)
        .failOffsetX(-10)
        .failOffsetY([-10, 10])
        .hitSlop({left: -EDGE})
        .onUpdate(e => {
          const t = Math.max(0, e.translationX);
          x.value =
            t < THRESHOLD ? t : Math.min(MAX, THRESHOLD + (t - THRESHOLD) * 0.35);
          const past = t >= THRESHOLD;
          if (past && !armed.value) scheduleOnRN(buzz);
          armed.value = past;
        })
        .onEnd(() => {
          if (armed.value) scheduleOnRN(reply);
        })
        .onFinalize(() => {
          armed.value = false;
          x.value = withSpring(0, {damping: 18, stiffness: 220});
        }),
    [x, armed, reply, buzz, enabled],
  );

  const moving = useAnimatedStyle(() => ({transform: [{translateX: x.value}]}));
  const arrow = useAnimatedStyle(() => ({
    opacity: interpolate(x.value, [8, THRESHOLD], [0, 1], Extrapolation.CLAMP),
    transform: [
      {scale: interpolate(x.value, [8, THRESHOLD], [0.4, 1], Extrapolation.CLAMP)},
    ],
  }));
  return (
    <GestureDetector gesture={pan}>
      <View>
        <Animated.View style={[styles.arrow, arrow]} pointerEvents="none">
          <View style={styles.circle}>
            <Ionicons name="arrow-undo" size={16} color={BRAND.sub} />
          </View>
        </Animated.View>
        <Animated.View style={moving}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  arrow: {
    position: 'absolute',
    left: 14,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  circle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.85)',
  },
});

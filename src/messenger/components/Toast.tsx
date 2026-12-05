import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Animated, Platform, StyleSheet, Text, ToastAndroid} from 'react-native';

// A short confirmation that needs no tap: Android's own toast, and on iPhone a small banner
// that fades in near the bottom and goes by itself. Usage:
//   const [toastView, toast] = useToast();
//   ...render {toastView} somewhere in the screen, then call toast('Sent').
export function useToast(): [React.ReactNode, (text: string) => void] {
  const [text, setText] = useState<string | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const show = useCallback(
    (next: string) => {
      if (Platform.OS === 'android') {
        ToastAndroid.show(next, ToastAndroid.SHORT);
        return;
      }
      if (timer.current) clearTimeout(timer.current);
      setText(next);
      opacity.stopAnimation();
      Animated.timing(opacity, {toValue: 1, duration: 150, useNativeDriver: true}).start();
      timer.current = setTimeout(() => {
        timer.current = null;
        Animated.timing(opacity, {toValue: 0, duration: 250, useNativeDriver: true}).start(
          ({finished}) => finished && setText(null),
        );
      }, 2000);
    },
    [opacity],
  );
  const view = text ? (
    <Animated.View
      pointerEvents="none"
      style={[styles.toast, {opacity}]}
      accessibilityLiveRegion="polite">
      <Text style={styles.text}>{text}</Text>
    </Animated.View>
  ) : null;
  return [view, show];
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: 96,
    alignItems: 'center',
    zIndex: 1000,
    elevation: 10,
  },
  text: {
    color: '#fff',
    fontSize: 14,
    backgroundColor: 'rgba(32,32,32,0.9)',
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 18,
    overflow: 'hidden',
    textAlign: 'center',
  },
});

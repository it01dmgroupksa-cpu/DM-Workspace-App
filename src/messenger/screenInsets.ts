import {Platform, useWindowDimensions} from 'react-native';
import {initialWindowMetrics, useSafeAreaInsets, type EdgeInsets} from 'react-native-safe-area-context';

// The insets for a screen that covers the whole phone (photo viewer, photo review, share).
// Messenger's own SafeAreaProvider sits inside the app's frame, below the status bar, so it
// can report no top inset at all; a full-screen Modal then put Back under the Dynamic Island
// where it can't be pressed. initialWindowMetrics is the phone's real window, measured at
// start, so each side uses the larger of the two.
export function screenInsets(
  measured: EdgeInsets,
  phone: EdgeInsets | null | undefined,
  landscape: boolean,
  os: string = Platform.OS,
): EdgeInsets {
  const p = phone ?? {top: 0, bottom: 0, left: 0, right: 0};
  // The phone's insets were measured upright: on its side, the notch is at the left or right
  // (which one isn't known), and the top needs nothing.
  const side = landscape ? Math.max(p.top, p.left, p.right) : 0;
  return {
    top: Math.max(measured.top, landscape ? 0 : p.top, os === 'ios' && !landscape ? 20 : 0),
    bottom: Math.max(measured.bottom, landscape ? Math.min(p.bottom, 21) : p.bottom),
    left: Math.max(measured.left, landscape ? side : p.left),
    right: Math.max(measured.right, landscape ? side : p.right),
  };
}

export function useScreenInsets(): EdgeInsets {
  const measured = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  return screenInsets(measured, initialWindowMetrics?.insets, width > height);
}

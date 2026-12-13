import React from 'react';
import Svg, {Path, Rect} from 'react-native-svg';

// An envelope, for the sidebar's Durar Mail entry (same strokes as src/components/icons.js).
export function MailIcon(props: any) {
  return (
    <Svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <Rect width="20" height="16" x="2" y="4" rx="2" />
      <Path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </Svg>
  );
}

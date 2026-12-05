import React from 'react';
import Svg, {Path} from 'react-native-svg';

// The composer's sticker button: a sticker with its corner peeled, the same glyph as the web
// Messenger's sticker button (ICONS.sticker in the ERP block), drawn like the outline icons
// beside it.
export function StickerIcon({size = 23, color}: {size?: number; color: string}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M20 12V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6z" />
      <Path d="M12 20v-4a4 4 0 0 1 4-4h4" />
      <Path d="M9 9.5h.01M15 9.5h.01" strokeWidth={2.4} />
      <Path d="M8 13.6c1.2.8 2.6.9 3.6.3" />
    </Svg>
  );
}

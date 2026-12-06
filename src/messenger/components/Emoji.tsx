import React from 'react';
import {Image, Text, type StyleProp, type TextStyle} from 'react-native';
import {IMAGE_MODE, asImage, emojiUrl, needsImages, segments, type ImageMode} from '../emojiImages';

// Text with the emoji this phone can't draw shown as pictures (see emojiImages.ts). Use the
// result as the children of a <Text>: plain text stays a string, so nothing changes on
// phones that draw every emoji themselves.
export function emojify(text: string, size: number, mode: ImageMode = IMAGE_MODE): React.ReactNode {
  if (!needsImages(text, mode)) return text;
  const side = Math.round(size * 1.15);
  return segments(text).map((s, i) =>
    'emoji' in s && asImage(s.version, mode) ? (
      <Image
        key={i}
        source={{uri: emojiUrl(s.file), cache: 'force-cache'}}
        style={{width: side, height: side}}
        accessibilityLabel={s.emoji}
      />
    ) : (
      s.text
    ),
  );
}

// A <Text> whose emoji are drawn as pictures where the phone can't draw them. `size` is the
// text's font size (the pictures match it).
export function EmojiText({
  children,
  size,
  style,
  numberOfLines,
}: {
  children: string;
  size: number;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  return (
    <Text style={style} numberOfLines={numberOfLines}>
      {emojify(children, size)}
    </Text>
  );
}

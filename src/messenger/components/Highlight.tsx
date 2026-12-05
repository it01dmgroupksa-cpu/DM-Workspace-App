import React from 'react';
import {StyleSheet, Text} from 'react-native';
import {highlightParts} from '../search';

// A search match inside a message, a file name or a result: marked as in WhatsApp.
export const hitStyle = StyleSheet.create({
  hit: {backgroundColor: 'rgba(255, 200, 0, 0.5)'},
}).hit;

// Plain text with the matches of `match` marked. Goes inside a <Text>; without a match it is
// just the text.
export function Highlight({text, match}: {text: string; match?: string}) {
  if (!match) return <>{text}</>;
  return (
    <>
      {highlightParts(text, match).map((part, i) =>
        part.hit ? (
          <Text key={i} style={hitStyle}>
            {part.text}
          </Text>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

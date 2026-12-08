import React from 'react';
import {Image, StyleSheet, View} from 'react-native';

// The Durar pattern behind a chat, as on the web: a 250 px tile (one exact repeat of the
// company artwork, lines at 8% strength) shown at 125 pt, repeated without a seam.
// Touches pass through it to the messages.
export default function ChatPattern() {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessible={false}>
      <Image source={require('../assets/chat-pattern.png')} resizeMode="repeat" style={styles.fill} />
    </View>
  );
}

const styles = StyleSheet.create({fill: {width: '100%', height: '100%'}});

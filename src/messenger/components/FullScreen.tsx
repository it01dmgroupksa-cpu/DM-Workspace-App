import React from 'react';
import {StyleSheet, View} from 'react-native';
import {BRAND} from '../config';
import {useScreenInsets} from '../screenInsets';

// The content of a Modal that covers the whole phone. Android draws the app edge to edge, so a Modal starts behind
// the clock and battery, where a header's Close can't be pressed; React Native's own SafeAreaView does nothing there.
export function FullScreen({children}: {children: React.ReactNode}) {
  const {top, bottom, left, right} = useScreenInsets();
  return <View style={[styles.full, {paddingTop: top, paddingBottom: bottom, paddingLeft: left, paddingRight: right}]}>{children}</View>;
}

const styles = StyleSheet.create({full: {flex: 1, backgroundColor: BRAND.card}});

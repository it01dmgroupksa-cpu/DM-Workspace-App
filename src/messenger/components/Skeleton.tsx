import React from 'react';
import {StyleSheet, View} from 'react-native';
import {BRAND} from '../config';
import {t} from '../i18n';

// Grey shapes where chats or messages will be, shown only when the phone has nothing saved to
// show yet (the first start on a phone, a chat never opened here) while the server answers.
// With anything saved, that shows at once instead.

const GREY = '#e6eaee';

// The chat list: rows the size of real ones (a photo, a name and a line of message).
const NAME_WIDTHS = ['46%', '62%', '38%', '55%', '42%', '58%', '35%', '50%'] as const;
export function ChatRowsSkeleton({rows = 8}: {rows?: number}) {
  return (
    <View
      style={styles.list}
      accessible
      accessibilityLabel={t('chats.loading')}
      testID="chats-skeleton">
      {Array.from({length: rows}, (_, i) => (
        <View key={i} style={styles.row}>
          <View style={styles.photo} />
          <View style={styles.body}>
            <View style={[styles.bar, styles.name, {width: NAME_WIDTHS[i % NAME_WIDTHS.length]}]} />
            <View style={[styles.bar, styles.line]} />
          </View>
        </View>
      ))}
    </View>
  );
}

// A chat: a few bubbles on each side, newest at the bottom.
const BUBBLES: {mine: boolean; width: `${number}%`}[] = [
  {mine: false, width: '58%'},
  {mine: false, width: '40%'},
  {mine: true, width: '52%'},
  {mine: false, width: '66%'},
  {mine: true, width: '36%'},
  {mine: true, width: '60%'},
];
export function BubblesSkeleton() {
  return (
    <View style={styles.bubbles} accessible accessibilityLabel={t('loading')} testID="messages-skeleton">
      {BUBBLES.map((b, i) => (
        <View
          key={i}
          style={[
            styles.bubble,
            b.mine ? styles.mine : styles.theirs,
            {width: b.width},
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {flex: 1, backgroundColor: '#fff', paddingTop: 6},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  photo: {width: 48, height: 48, borderRadius: 24, backgroundColor: GREY},
  body: {
    flex: 1,
    gap: 9,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  bar: {height: 12, borderRadius: 6, backgroundColor: GREY},
  name: {height: 14},
  line: {width: '80%'},
  bubbles: {padding: 12, gap: 10, justifyContent: 'flex-end', flex: 1},
  bubble: {height: 34, borderRadius: 12, opacity: 0.8},
  mine: {alignSelf: 'flex-end', backgroundColor: BRAND.mine},
  theirs: {alignSelf: 'flex-start', backgroundColor: '#fff'},
});

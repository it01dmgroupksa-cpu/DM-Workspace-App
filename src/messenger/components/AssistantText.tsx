import React, {useMemo} from 'react';
import {ScrollView, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {BRAND} from '../config';
import {blocks, hasMarkdown, type Block} from '../markdown';
import {RichText} from './RichText';

// A Durar Assistant answer: its Markdown tables drawn as rows and columns (sliding
// sideways when wider than the bubble), headings, lists and bold, instead of pipes and
// stars. Plain answers stay one RichText, exactly as before.
export function AssistantText({
  text,
  names,
  meNames,
  onHold,
  match,
}: {
  text: string;
  names: string[];
  meNames: string[];
  onHold?: () => void;
  match?: string;
}) {
  const parts = useMemo(() => (hasMarkdown(text) ? blocks(text) : null), [text]);
  // The bubble is at most 82% of the screen less its padding; a table takes its own width
  // up to that, so it neither collapses nor overflows the bubble.
  const room = useWindowDimensions().width * 0.82 - 20;
  const rich = (value: string) => (
    <RichText text={value} names={names} meNames={meNames} onHold={onHold} match={match} />
  );
  if (!parts) return rich(text);
  return (
    <View style={styles.wrap}>
      {parts.map((b: Block, i) => (
        <View key={i} style={i ? styles.gap : null}>
          {b.kind === 'text' ? (
            rich(b.text)
          ) : b.kind === 'heading' ? (
            rich(`*${b.text.replace(/^\*|\*$/g, '')}*`)
          ) : b.kind === 'rule' ? (
            <View style={styles.rule} />
          ) : b.kind === 'list' ? (
            b.items.map((item, n) => (
              <View key={n} style={styles.item}>
                <Text style={styles.bullet}>{b.ordered ? `${n + 1}.` : '•'}</Text>
                <View style={styles.itemText}>{rich(item)}</View>
              </View>
            ))
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator
              style={[styles.table, {width: Math.min(room, FIRST + OTHER * (b.head.length - 1) + 2)}]}
              contentContainerStyle={styles.tableInner}>
              <View>
                <Row cells={b.head} numeric={b.numeric} head />
                {b.rows.map((r, n) => (
                  <Row key={n} cells={r} numeric={b.numeric} striped={n % 2 === 1} last={n === b.rows.length - 1} />
                ))}
              </View>
            </ScrollView>
          )}
        </View>
      ))}
    </View>
  );
}

function Row({
  cells,
  numeric,
  head,
  striped,
  last,
}: {
  cells: string[];
  numeric: boolean[];
  head?: boolean;
  striped?: boolean;
  last?: boolean;
}) {
  return (
    <View style={[styles.row, head && styles.headRow, striped && styles.striped, last && styles.lastRow]}>
      {numeric.map((num, c) => {
        const value = cells[c] ?? '';
        const bold = head || /^\*[^*]+\*$/.test(value);
        return (
          <Text
            key={c}
            style={[styles.cell, c === 0 ? styles.firstCell : styles.otherCell, num && styles.num, bold && styles.bold]}>
            {value.replace(/^\*([^*]+)\*$/, '$1').replace(/\*([^*\n]+)\*/g, '$1')}
          </Text>
        );
      })}
    </View>
  );
}

const FIRST = 150;
const OTHER = 96;
const styles = StyleSheet.create({
  wrap: {alignSelf: 'stretch'},
  gap: {marginTop: 6},
  rule: {height: 1, backgroundColor: BRAND.line, marginVertical: 2},
  item: {flexDirection: 'row', marginTop: 2},
  bullet: {width: 20, fontSize: 15.5, lineHeight: 21, color: BRAND.text},
  itemText: {flex: 1},
  table: {
    borderWidth: 1,
    borderColor: 'rgba(17,27,33,0.14)',
    borderRadius: 6,
  },
  tableInner: {flexGrow: 1},
  row: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(17,27,33,0.12)',
  },
  headRow: {backgroundColor: 'rgba(17,27,33,0.06)'},
  striped: {backgroundColor: 'rgba(17,27,33,0.03)'},
  lastRow: {borderBottomWidth: 0},
  cell: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    fontSize: 13,
    lineHeight: 18,
    color: BRAND.text,
  },
  // Fixed widths keep every row's columns lined up; the first column holds the labels.
  firstCell: {width: FIRST},
  otherCell: {width: OTHER},
  num: {textAlign: 'right', fontVariant: ['tabular-nums']},
  bold: {fontWeight: '700'},
});

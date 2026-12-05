import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type ViewToken,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {
  addRecent,
  emojiOf,
  loadRecent,
  saveRecent,
  searchEmoji,
  type Emoji,
} from '../emoji';

type Icon = React.ComponentProps<typeof Ionicons>['name'];
const CATEGORIES: {key: string; label: string; icon: Icon}[] = [
  {key: 'people', label: 'Smileys & people', icon: 'happy-outline'},
  {key: 'nature', label: 'Animals & nature', icon: 'leaf-outline'},
  {key: 'food', label: 'Food & drink', icon: 'fast-food-outline'},
  {key: 'activities', label: 'Activities', icon: 'football-outline'},
  {key: 'travel', label: 'Travel & places', icon: 'car-outline'},
  {key: 'objects', label: 'Objects', icon: 'bulb-outline'},
  {key: 'symbols', label: 'Symbols', icon: 'heart-outline'},
  {key: 'flags', label: 'Flags', icon: 'flag-outline'},
];
const RECENT = {key: 'recent', label: 'Recently used', icon: 'time-outline' as Icon};

type Row = {key: string; section: string; head?: string; items?: Emoji[]};
const HEAD = 32;
const CELL = 46;

// Every emoji, by category, with a search box and the ones used lately first. Pure JS
// (the list is bundled in emojiData.ts), so it can be used anywhere: reactions now, the
// message box later.
export function EmojiPicker({
  visible,
  me,
  title = 'Choose a reaction',
  onClose,
  onPick,
}: {
  visible: boolean;
  // Whose recently used emoji to show (kept on this phone per employee).
  me: string;
  title?: string;
  onClose: () => void;
  onPick: (emoji: string) => void;
}) {
  const {width, height} = useWindowDimensions();
  const columns = Math.max(6, Math.floor((width - 12) / CELL));
  const [query, setQuery] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const [active, setActive] = useState('people');
  const list = useRef<FlatList<Row>>(null);

  useEffect(() => {
    if (!visible) return setQuery('');
    let live = true;
    loadRecent(me).then(found => {
      if (!live) return;
      setRecent(found);
      setActive(found.length ? RECENT.key : 'people');
    });
    return () => {
      live = false;
    };
  }, [visible, me]);

  const sections = useMemo(
    () => (recent.length ? [RECENT, ...CATEGORIES] : CATEGORIES),
    [recent.length],
  );
  const rows = useMemo(() => {
    const out: Row[] = [];
    const chunk = (section: string, items: Emoji[]) => {
      for (let i = 0; i < items.length; i += columns)
        out.push({key: `${section}-${i}`, section, items: items.slice(i, i + columns)});
    };
    if (query.trim()) {
      chunk('search', searchEmoji(query));
      return out;
    }
    for (const s of sections) {
      out.push({key: s.key, section: s.key, head: s.label});
      chunk(
        s.key,
        s.key === RECENT.key ? recent.map(char => ({char, name: ''})) : emojiOf(s.key),
      );
    }
    return out;
  }, [query, sections, recent, columns]);
  // Every row has a fixed height, so a category tab can jump straight to its heading.
  const offsets = useMemo(() => {
    let at = 0;
    return rows.map(r => {
      const start = at;
      at += r.head ? HEAD : CELL;
      return start;
    });
  }, [rows]);

  // The tab of the category being looked at is highlighted while scrolling.
  const onViewable = useRef(({viewableItems}: {viewableItems: ViewToken<Row>[]}) => {
    const first = viewableItems[0]?.item;
    if (first && first.section !== 'search') setActive(first.section);
  }).current;
  const viewability = useRef({itemVisiblePercentThreshold: 50}).current;

  function jump(section: string) {
    const index = rows.findIndex(r => r.head && r.section === section);
    if (index < 0) return;
    setActive(section);
    list.current?.scrollToIndex({index, animated: false});
  }
  function pick(emoji: string) {
    const next = addRecent(recent, emoji);
    setRecent(next);
    saveRecent(me, next);
    onPick(emoji);
  }

  const cellWidth = (width - 12) / columns;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.flex} onPress={onClose} accessibilityLabel="Close" />
        <View style={[styles.sheet, {height: Math.round(height * 0.58)}]}>
          <View style={styles.top}>
            <Text style={styles.title}>{title}</Text>
            <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close">
              <Ionicons name="close" size={22} color={BRAND.sub} />
            </Pressable>
          </View>
          <View style={styles.search}>
            <Ionicons name="search" size={17} color={BRAND.muted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search emoji"
              placeholderTextColor={BRAND.muted}
              autoCorrect={false}
              autoCapitalize="none"
              style={styles.input}
            />
            {query ? (
              <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear search">
                <Ionicons name="close-circle" size={17} color={BRAND.muted} />
              </Pressable>
            ) : null}
          </View>
          {!query.trim() ? (
            <View style={styles.tabs}>
              {sections.map(s => (
                <Pressable
                  key={s.key}
                  onPress={() => jump(s.key)}
                  accessibilityLabel={s.label}
                  style={[styles.tab, active === s.key && styles.tabOn]}>
                  <Ionicons
                    name={s.icon}
                    size={20}
                    color={active === s.key ? BRAND.accent : BRAND.muted}
                  />
                </Pressable>
              ))}
            </View>
          ) : null}
          <FlatList
            ref={list}
            data={rows}
            keyExtractor={r => r.key}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={12}
            windowSize={7}
            getItemLayout={(_, index) => ({
              length: rows[index]?.head ? HEAD : CELL,
              offset: offsets[index] ?? 0,
              index,
            })}
            onViewableItemsChanged={onViewable}
            viewabilityConfig={viewability}
            contentContainerStyle={styles.grid}
            ListEmptyComponent={
              <Text style={styles.empty}>No emoji found</Text>
            }
            renderItem={({item}) =>
              item.head ? (
                <Text style={styles.head}>{item.head}</Text>
              ) : (
                <View style={styles.row}>
                  {item.items!.map(e => (
                    <Pressable
                      key={e.char}
                      onPress={() => pick(e.char)}
                      accessibilityLabel={e.name || e.char}
                      style={({pressed}) => [
                        styles.cell,
                        {width: cellWidth},
                        pressed && {backgroundColor: BRAND.bg},
                      ]}>
                      <Text style={styles.emoji}>{e.char}</Text>
                    </Pressable>
                  ))}
                </View>
              )
            }
          />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: {flex: 1},
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 10,
    paddingBottom: 16,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 12,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  title: {fontSize: 16, fontWeight: '700', color: BRAND.text},
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: BRAND.bg,
  },
  input: {flex: 1, fontSize: 15, color: BRAND.text, paddingVertical: 8},
  tabs: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingHorizontal: 6,
    paddingTop: 6,
    borderBottomWidth: 1,
    borderBottomColor: BRAND.line,
  },
  tab: {
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabOn: {borderBottomColor: BRAND.accent},
  grid: {paddingHorizontal: 6, paddingBottom: 8},
  head: {
    height: HEAD,
    lineHeight: HEAD,
    fontSize: 12.5,
    fontWeight: '700',
    color: BRAND.muted,
    paddingHorizontal: 6,
  },
  row: {flexDirection: 'row', height: CELL},
  cell: {height: CELL, alignItems: 'center', justifyContent: 'center', borderRadius: 8},
  emoji: {fontSize: 28},
  empty: {textAlign: 'center', color: BRAND.muted, marginTop: 24},
});

import React, {useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import {BRAND} from '../config';
import type {Sticker, StickerLibrary, StickerTab} from '../stickers/library';
import {t, type StringKey} from '../i18n';

// The sticker tray under the message box, as in WhatsApp: tabs along the top (the company's
// own set first), a grid of stickers, tap to send, hold to star or remove. "+" makes a sticker
// from a photo, with its background removed if wanted.

const TABS: {tab: StickerTab; icon: React.ComponentProps<typeof Ionicons>['name']; label: StringKey}[] = [
  {tab: 'company', icon: 'business-outline', label: 'stickers.company'},
  {tab: 'recent', icon: 'time-outline', label: 'stickers.recent'},
  {tab: 'favourites', icon: 'star-outline', label: 'stickers.favourites'},
  {tab: 'mine', icon: 'albums-outline', label: 'stickers.mine'},
  {tab: 'pack', icon: 'happy-outline', label: 'stickers.pack'},
];
const EMPTY: Record<StickerTab, StringKey | null> = {
  company: 'stickers.company.none',
  recent: 'stickers.recent.none',
  favourites: 'stickers.favourites.none',
  mine: 'stickers.mine.none',
  pack: null,
};
export const TRAY_HEIGHT = 300;
const COLUMNS = 4;

export function StickerTray({
  library,
  onSend,
  onCutout,
}: {
  library: StickerLibrary;
  onSend: (sticker: Sticker) => void;
  onCutout?: (file: {uri: string; mime: string}) => Promise<{uri: string; mime: string}>;
}) {
  // Opens on the company set; without one, on Recent, then on the Emoji pack.
  const [tab, setTab] = useState<StickerTab>(() =>
    library.list('company').length ? 'company' : library.list('recent').length ? 'recent' : 'pack',
  );
  const [making, setMaking] = useState(false);
  const {width} = useWindowDimensions();
  const size = Math.floor(width / COLUMNS);
  const items = library.list(tab);
  const empty = EMPTY[tab];

  function hold(s: Sticker) {
    const starred = library.isFavourite(s.id);
    Alert.alert(t('sticker'), undefined, [
      {
        text: starred ? t('sticker.unfavourite') : t('sticker.favourite'),
        onPress: () => library.setFavourite(s.id, !starred),
      },
      ...(s.source !== 'pack' && s.source !== 'company'
        ? [
            {
              text: t('sticker.delete'),
              style: 'destructive' as const,
              onPress: () => library.remove(s.id),
            },
          ]
        : []),
      {text: t('cancel'), style: 'cancel' as const},
    ]);
  }
  async function make() {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.9,
      });
      if (result.canceled) return;
      const a = result.assets[0];
      let file = {uri: a.uri, mime: a.mimeType || 'image/jpeg'};
      // As in WhatsApp: keep the photo as it is, or cut out what is in it.
      const cut = onCutout
        ? await new Promise<boolean | null>(resolve =>
            Alert.alert(t('sticker.make.title'), t('sticker.remove.bg.q'), [
              {text: t('sticker.remove.bg'), onPress: () => resolve(true)},
              {text: t('sticker.keep'), onPress: () => resolve(false)},
              {text: t('cancel'), style: 'cancel', onPress: () => resolve(null)},
            ], {cancelable: true, onDismiss: () => resolve(null)}),
          )
        : false;
      if (cut === null) return;
      setMaking(true);
      if (cut && onCutout) file = await onCutout(file);
      const sticker = await library.addFromFile(file.uri, file.mime);
      setTab('mine');
      onSend(sticker);
    } catch (error: any) {
      Alert.alert(t('sticker'), error?.message || t('sticker.make.failed'));
    } finally {
      setMaking(false);
    }
  }

  return (
    <View style={styles.tray}>
      <View style={styles.tabs}>
        {TABS.map(x => (
          <Pressable
            key={x.tab}
            onPress={() => setTab(x.tab)}
            style={[styles.tab, tab === x.tab && styles.tabOn]}
            accessibilityRole="tab"
            accessibilityState={{selected: tab === x.tab}}
            accessibilityLabel={t(x.label)}>
            <Ionicons
              name={x.icon}
              size={22}
              color={tab === x.tab ? BRAND.accent : BRAND.sub}
            />
          </Pressable>
        ))}
        <View style={styles.grow} />
        <Pressable
          onPress={make}
          disabled={making}
          style={styles.tab}
          accessibilityLabel={t('sticker.make.from.photo')}>
          {making ? (
            <ActivityIndicator color={BRAND.accent} />
          ) : (
            <Ionicons name="add-circle-outline" size={24} color={BRAND.accent} />
          )}
        </Pressable>
      </View>
      {items.length ? (
        <FlatList
          key={tab}
          data={items}
          numColumns={COLUMNS}
          keyExtractor={s => s.id}
          keyboardShouldPersistTaps="handled"
          renderItem={({item}) => (
            <Pressable
              onPress={() => onSend(item)}
              onLongPress={() => hold(item)}
              delayLongPress={300}
              style={[styles.cell, {width: size, height: size}]}
              accessibilityLabel={item.emoji ? t('sticker.with.emoji', {emoji: item.emoji}) : t('sticker')}>
              <Image
                source={item.asset ?? {uri: item.uri}}
                style={styles.image}
                resizeMode="contain"
              />
              {library.isFavourite(item.id) && tab !== 'favourites' ? (
                <Ionicons name="star" size={12} color="#f5b400" style={styles.star} />
              ) : null}
            </Pressable>
          )}
        />
      ) : (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>{empty ? t(empty) : ''}</Text>
          {tab === 'mine' ? (
            <Pressable onPress={make} style={styles.makeButton}>
              <Ionicons name="add" size={18} color="#fff" />
              <Text style={styles.makeText}>{t('sticker.make')}</Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  grow: {flex: 1},
  tray: {height: TRAY_HEIGHT, backgroundColor: '#f0f2f5'},
  tabs: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  tab: {paddingHorizontal: 12, paddingVertical: 9, borderBottomWidth: 2, borderBottomColor: 'transparent'},
  tabOn: {borderBottomColor: BRAND.accent},
  cell: {padding: 8, alignItems: 'center', justifyContent: 'center'},
  image: {width: '100%', height: '100%'},
  star: {position: 'absolute', top: 6, end: 6},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14},
  emptyText: {color: BRAND.sub, textAlign: 'center', fontSize: 14, lineHeight: 20},
  makeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: BRAND.accent,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
  },
  makeText: {color: '#fff', fontWeight: '700'},
});

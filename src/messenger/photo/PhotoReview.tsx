import React, {useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  StatusBar,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {WebView} from 'react-native-webview';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import type {PickedFile} from '../components/Composer';
import {EDITOR_HTML} from './editorHtml';
import {captionsForSend, isPhoto, photoDataUrl, saveEdited, withCaption} from './files';
import {clampMessage, lengthNote} from '../length';

// Before photos are sent: see them, crop or draw on any of them, drop the ones not wanted,
// give each its own caption (the caption box follows the photo shown, as in WhatsApp), then
// send. Videos picked with them are shown and sent unchanged.
export function PhotoReview({
  files,
  onSend,
  onCancel,
  maxLength = 10000,
}: {
  files: PickedFile[] | null;
  // Every file carries its own caption ('' for none).
  onSend: (files: PickedFile[]) => void;
  onCancel: () => void;
  // The panel's longest message (Limits.body): a longer caption is cut, with a note.
  maxLength?: number;
}) {
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<PickedFile[]>([]);
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState<string | null>(null); // the photo as a data URL
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const web = useRef<WebView>(null);

  useEffect(() => {
    setItems(files || []);
    setIndex(0);
    setEditing(null);
    setBusy(false);
    setNote('');
  }, [files]);

  const current = items[Math.min(index, items.length - 1)];

  async function edit() {
    if (!current || !isPhoto(current)) return;
    setBusy(true);
    try {
      setEditing(await photoDataUrl(current));
    } catch {
      Alert.alert('Photo', 'This photo cannot be edited.');
    } finally {
      setBusy(false);
    }
  }
  async function fromEditor(raw: string) {
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.type === 'ready' && editing)
      web.current?.postMessage(JSON.stringify({type: 'load', src: editing}));
    else if (m.type === 'cancel') setEditing(null);
    else if (m.type === 'error') {
      setEditing(null);
      Alert.alert('Photo', m.message || 'This photo cannot be edited.');
    } else if (m.type === 'done') {
      if (!m.edited) return setEditing(null); // nothing changed: keep the original
      setBusy(true);
      try {
        const saved = await saveEdited(current, m.data);
        // The edited photo keeps the caption written for it.
        setItems(list => list.map((f, i) => (i === index ? {...saved, caption: f.caption} : f)));
      } catch (error: any) {
        Alert.alert('Photo', error.message);
      } finally {
        setBusy(false);
        setEditing(null);
      }
    }
  }
  function remove() {
    const next = items.filter((_, i) => i !== index);
    if (!next.length) return onCancel();
    setItems(next);
    setIndex(Math.max(0, Math.min(index, next.length - 1)));
  }

  return (
    <Modal
      visible={!!files}
      animationType="slide"
      // The whole screen, as on WhatsApp: not an iOS card with the chat showing above it, and on
      // Android under the status and navigation bars (the insets keep the buttons clear of them).
      presentationStyle="fullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => (editing ? setEditing(null) : onCancel())}>
      <View style={[styles.screen, {paddingTop: insets.top}]}>
        <StatusBar barStyle="light-content" />
        {editing ? (
          <WebView
            ref={web}
            originWhitelist={['*']}
            source={{html: EDITOR_HTML}}
            onMessage={e => fromEditor(e.nativeEvent.data)}
            style={styles.web}
            scrollEnabled={false}
            bounces={false}
            overScrollMode="never"
            setSupportMultipleWindows={false}
          />
        ) : (
          <>
            <View style={styles.top}>
              <Pressable
                accessibilityLabel="Cancel"
                hitSlop={8}
                style={styles.round}
                onPress={onCancel}>
                <Ionicons name="close" size={24} color="#fff" />
              </Pressable>
              <Text style={styles.count}>
                {items.length > 1 ? `${index + 1} of ${items.length}` : ''}
              </Text>
              <View style={styles.row}>
                {current && isPhoto(current) ? (
                  <Pressable style={styles.pill} onPress={edit} disabled={busy}>
                    <Ionicons name="crop" size={18} color="#fff" />
                    <Text style={styles.pillText}>Crop / Pen</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityLabel="Remove this one"
                  hitSlop={8}
                  style={styles.round}
                  onPress={remove}>
                  <Ionicons name="trash-outline" size={21} color="#fff" />
                </Pressable>
              </View>
            </View>
            <View style={styles.stage}>
              {current && isPhoto(current) ? (
                <Image
                  source={{uri: current.uri}}
                  style={styles.photo}
                  resizeMode="contain"
                />
              ) : current ? (
                <View style={styles.other}>
                  <Ionicons name="videocam" size={56} color="#fff" />
                  <Text style={styles.otherText}>{current.name}</Text>
                </View>
              ) : null}
              {busy ? (
                <ActivityIndicator style={StyleSheet.absoluteFill} color="#fff" size="large" />
              ) : null}
            </View>
            {/* Android runs edge to edge, so the keyboard covers this window instead of
                shrinking it: lift the caption on both platforms. The bottom inset below is
                already room the keyboard covers, so it is taken out of the lift. */}
            <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-insets.bottom}>
            {note ? <Text style={styles.note}>{note}</Text> : null}
            <TextInput
              value={current?.caption || ''}
              onChangeText={value => {
                const kept = clampMessage(value, maxLength);
                setNote(kept.cut ? lengthNote(maxLength, kept.cut) : '');
                setItems(list => withCaption(list, Math.min(index, list.length - 1), kept.text));
              }}
              placeholder="Add a caption"
              placeholderTextColor="rgba(255,255,255,0.55)"
              style={styles.caption}
              multiline
              accessibilityLabel={items.length > 1 ? `Caption for item ${index + 1}` : 'Caption'}
            />
            <View style={[styles.bottom, {paddingBottom: insets.bottom + 10}]}>
              <ScrollView horizontal contentContainerStyle={styles.thumbs}>
                {items.length > 1
                  ? items.map((f, i) => (
                      <Pressable
                        key={f.uri + i}
                        accessibilityLabel={`Item ${i + 1}${f.caption?.trim() ? ', has a caption' : ''}`}
                        onPress={() => {
                          setIndex(i);
                          setNote('');
                        }}
                        style={[styles.thumb, i === index && styles.thumbOn]}>
                        {isPhoto(f) ? (
                          <Image source={{uri: f.uri}} style={styles.thumbImage} />
                        ) : (
                          <Ionicons name="videocam" size={22} color="#fff" />
                        )}
                      </Pressable>
                    ))
                  : null}
              </ScrollView>
              <Pressable
                accessibilityLabel="Send"
                style={styles.send}
                disabled={busy || !items.length}
                onPress={() => onSend(captionsForSend(items))}>
                <Ionicons name="send" size={22} color="#fff" />
                {items.length > 1 ? <Text style={styles.sendText}>{items.length}</Text> : null}
              </Pressable>
            </View>
            </KeyboardAvoidingView>
          </>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#000'},
  web: {flex: 1, backgroundColor: '#000'},
  top: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 8},
  row: {flexDirection: 'row', alignItems: 'center', gap: 10},
  round: {width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.14)'},
  pill: {flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, paddingHorizontal: 14, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.14)'},
  pillText: {color: '#fff', fontWeight: '600'},
  count: {color: '#fff', fontWeight: '600'},
  stage: {flex: 1, justifyContent: 'center'},
  photo: {flex: 1, width: '100%'},
  other: {alignItems: 'center', gap: 10},
  otherText: {color: '#fff'},
  note: {marginHorizontal: 14, marginTop: 6, color: '#fbbf24', fontSize: 13},
  caption: {marginHorizontal: 12, marginTop: 8, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 10, maxHeight: 110, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.14)', color: '#fff', fontSize: 16},
  bottom: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingTop: 10, gap: 10},
  thumbs: {gap: 8, alignItems: 'center'},
  thumb: {width: 52, height: 52, borderRadius: 8, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#222', borderWidth: 2, borderColor: 'transparent'},
  thumbOn: {borderColor: '#fff'},
  thumbImage: {width: '100%', height: '100%'},
  send: {marginLeft: 'auto', minWidth: 56, height: 56, borderRadius: 28, paddingHorizontal: 14, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: '#25a36f'},
  sendText: {color: '#fff', fontWeight: '700'},
});

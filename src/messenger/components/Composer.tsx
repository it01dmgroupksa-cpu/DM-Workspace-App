import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  AppState,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Clipboard from 'expo-clipboard';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import RNBlobUtil from 'react-native-blob-util';
import {BRAND} from '../config';
import {clock, personOf} from '../format';
import {Waveform, levelOf} from './Waveform';
import {
  insertMention,
  matchPeople,
  mentionQuery,
  stillMentioned,
} from '../mentions';
import {isRtl} from '../richtext';
import {Avatar} from './Avatar';
import type {Message, MessageLocation, Person} from '../types';
import {PollComposer} from './Poll';
import {LocationSheet} from './LocationSheet';
import {StickerIcon} from './StickerIcon';
import {ReplyThumb} from './ReplyThumb';
import {clampMessage, lengthNote} from '../length';
import {
  CLIP_IMAGE,
  clipDecision,
  fingerprint,
  loadDismissal,
  needsFingerprint,
  saveDismissal,
  type Dismissal,
} from '../clipPhoto';
import {StickerTray} from './StickerTray';
import type {Sticker, StickerLibrary} from '../stickers/library';
import {PhotoReview} from '../photo/PhotoReview';
import {isPhoto} from '../photo/files';
import {onHandOver, takeHandOver, type Shared} from '../share/inbox';
import {close as stopVoice} from '../voice';

export type PickedFile = {
  uri: string;
  name: string;
  mime: string;
  size: number;
  // Sent as a document: a photo keeps its full size and quality (the panel doesn't shrink it).
  original?: boolean;
  // A JPEG the phone already compressed (the picker's quality, the photo editor): the panel
  // doesn't encode it a second time when it is within the panel's photo size.
  compressed?: boolean;
  // Its own caption, written for it in the photo preview (PhotoReview).
  caption?: string;
};
type Props = {
  conversationId: string;
  disabled?: string;
  replyTo: Message | null;
  editing: Message | null;
  me: string;
  people: Map<string, Person>;
  inCall: boolean;
  onCancel: () => void;
  onSend: (text: string, mention: {users: string[]; all: boolean}) => void;
  // Who can be @mentioned here (a group's members besides me), and whether I may @all.
  mentionable?: Person[];
  canMentionAll?: boolean;
  onFiles: (
    files: PickedFile[],
    voice: boolean,
    conversationId: string,
    caption?: string,
  ) => void;
  onTyping: () => void;
  // Sharing my location is offered where onLocation is given (not in the CEO agent's chat).
  onLocation?: (location: MessageLocation) => void;
  // The longest message the panel takes (Limits.body); a longer paste is cut, with a note.
  maxLength?: number;
  // Polls are offered where onPoll is given (not in the CEO agent's chat).
  onPoll?: (poll: {question: string; options: string[]; multiple: boolean}) => void;
  // Stickers are offered where both are given (not in the CEO agent's chat).
  stickers?: StickerLibrary;
  onSticker?: (sticker: Sticker) => void;
  // Making a sticker: remove the picture's background (the panel does it).
  onCutout?: (file: {uri: string; mime: string}) => Promise<{uri: string; mime: string}>;
  // The chat's saved draft, kept while typing so it survives leaving and restarts.
  draft?: string;
  onDraft?: (text: string) => void;
};

async function sizeOf(uri: string) {
  try {
    return (
      Number(
        (
          await RNBlobUtil.fs.stat(
            decodeURIComponent(uri.replace(/^file:\/\//, '')),
          )
        ).size,
      ) || 0
    );
  } catch {
    return 0;
  }
}

export type ComposerHandle = {
  recording: () => boolean;
  finish: () => Promise<void>;
  focus: () => void;
};

const BARS = 32;
const RECORD_OPTIONS = {...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true};

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  {
    conversationId,
    disabled,
    replyTo,
    editing,
    me,
    people,
    inCall,
    onCancel,
    onSend,
    onFiles,
    onTyping,
    draft = '',
    onDraft,
    mentionable,
    canMentionAll,
    onPoll,
    onLocation,
    maxLength = 10000,
    stickers,
    onSticker,
    onCutout,
  },
  ref,
) {
  const [text, setText] = useState(draft);
  // Shown when a paste or share went past the longest message (the rest was cut).
  const [lengthCut, setLengthCut] = useState('');
  function fitted(value: string) {
    const kept = clampMessage(value, maxLength);
    setLengthCut(kept.cut ? lengthNote(maxLength, kept.cut) : '');
    return kept.text;
  }
  const [locating, setLocating] = useState(false);
  // @mentions: where the cursor is, who was picked (user -> name as inserted), and a
  // one-time cursor move after a name is inserted.
  const [cursor, setCursor] = useState(0);
  const [chosen, setChosen] = useState<Map<string, string>>(new Map());
  const [forced, setForced] = useState<
    {start: number; end: number} | undefined
  >();
  const [menu, setMenu] = useState(false);
  // iOS will not open the photo or document picker while the attach menu is still closing (it
  // does nothing, silently). A choice in the menu waits for the menu's onDismiss, or a timer.
  const afterMenu = useRef<null | (() => void)>(null);
  function runAfterMenu() {
    const action = afterMenu.current;
    afterMenu.current = null;
    action?.();
  }
  function fromMenu(action: () => void) {
    setMenu(false);
    if (Platform.OS !== 'ios') return action();
    afterMenu.current = action;
    setTimeout(runAfterMenu, 800);
  }
  // Photos picked to send, shown in the preview until sent or cancelled.
  const [review, setReview] = useState<{files: PickedFile[]; target: string} | null>(null);
  const [polling, setPolling] = useState(false);
  // The sticker tray shows in place of the keyboard.
  const [tray, setTray] = useState(false);
  const input = useRef<TextInput>(null);
  // A copied picture: the message box's own Paste menu offers text only, so a "Paste photo" chip
  // appears above it and opens the photo preview, as pasting a picture does on WhatsApp. Pasted or
  // closed, the chip stays away for that picture, across restarts too (clipPhoto.ts), and comes
  // back for a newly copied one.
  const [clipPhoto, setClipPhoto] = useState(false);
  const dismissal = useRef<Dismissal | null | undefined>(undefined); // undefined: not loaded yet
  const clipCheck = useRef(0);
  function forgetDismissal() {
    dismissal.current = null;
    saveDismissal(null);
  }
  async function checkClip() {
    const mine = ++clipCheck.current;
    try {
      if (dismissal.current === undefined) {
        const loaded = await loadDismissal();
        if (dismissal.current === undefined) dismissal.current = loaded; // not changed meanwhile
      }
      const has = await Clipboard.hasImageAsync();
      const kept = dismissal.current;
      let fp: string | null = null;
      if (has && needsFingerprint(kept, Platform.OS))
        fp = fingerprint((await Clipboard.getImageAsync(CLIP_IMAGE))?.data || '');
      if (mine !== clipCheck.current) return; // a newer check is under way
      const decision = clipDecision(has, kept, fp);
      if (decision.forget) forgetDismissal();
      setClipPhoto(decision.show);
    } catch {
      if (mine === clipCheck.current) setClipPhoto(false);
    }
  }
  // Closed or pasted: remember this picture (on Android by its fingerprint).
  async function dismissClip(data?: string) {
    setClipPhoto(false);
    const kept: Dismissal = {at: Date.now()};
    dismissal.current = kept;
    try {
      if (!data && Platform.OS === 'android')
        data = (await Clipboard.getImageAsync(CLIP_IMAGE))?.data || undefined;
      if (data) kept.fp = fingerprint(data);
    } catch {
      /* kept without a fingerprint: it lasts until the clipboard is seen to change */
    }
    if (dismissal.current === kept) saveDismissal(kept);
  }
  useEffect(() => {
    checkClip();
    // Something new was copied while the app is open: whatever was closed no longer applies.
    const changed = Clipboard.addClipboardListener(() => {
      forgetDismissal();
      checkClip();
    });
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') checkClip();
    });
    return () => {
      changed.remove();
      app.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function pastePhoto() {
    setClipPhoto(false);
    const target = conversationId;
    try {
      const image = await Clipboard.getImageAsync(CLIP_IMAGE);
      if (!image?.data) return;
      dismissClip(image.data);
      const path = `${RNBlobUtil.fs.dirs.CacheDir}/pasted-${Date.now()}.jpg`;
      await RNBlobUtil.fs.writeFile(path, image.data.replace(/^data:[^,]*,/, ''), 'base64');
      const uri = `file://${path}`;
      setReview({
        files: [{uri, name: `photo-${Date.now()}.jpg`, mime: 'image/jpeg', size: await sizeOf(uri)}],
        target,
      });
    } catch {
      Alert.alert('Paste', 'That picture could not be pasted.');
    }
  }
  function toggleTray() {
    if (tray) {
      setTray(false);
      input.current?.focus();
    } else {
      Keyboard.dismiss();
      setTray(true);
    }
  }
  const [recording, setRecording] = useState<{
    started: number;
    conversationId: string;
  } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const recorder = useAudioRecorder(RECORD_OPTIONS);
  const recState = useAudioRecorderState(recorder, 80);
  const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(0.08));
  const starting = useRef(false);
  const live = useRef(true);

  useEffect(() => {
    if (editing) {
      setText(editing.body);
      setChosen(
        new Map(
          (editing.mentions || []).map(u => [u, personOf(people, u).name]),
        ),
      );
    } else setChosen(new Map());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  // Each reading of the microphone pushes a bar in from the right, like WhatsApp.
  useEffect(() => {
    if (!recording) return;
    setLevels(old => [...old.slice(1), levelOf(recState.metering)]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recState.metering, recState.durationMillis]);
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      const secs = (Date.now() - recording.started) / 1000;
      setElapsed(secs);
      if (secs >= 300) stopRecording(false);
    }, 250);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  // The chat screen calls finish() before leaving, so a voice note in progress is sent
  // to the chat it was recorded in rather than lost.
  const recordingRef = useRef(recording);
  recordingRef.current = recording;
  useImperativeHandle(ref, () => ({
    recording: () => !!recordingRef.current,
    finish: () => stopRecording(false),
    focus: () => input.current?.focus(),
  }));

  // Shared to this chat from another app (share/ShareBridge.tsx): photos and videos open in
  // the preview when there is a photo among them, other files are sent, and text or a link
  // waits in the message box to be sent or changed.
  const latest = useRef({text, onFiles, onDraft});
  latest.current = {text, onFiles, onDraft};
  useEffect(() => {
    const receive = (shared: Shared) => {
      const now = latest.current;
      if (shared.text) {
        const next = fitted(
          now.text.trim() ? `${now.text.replace(/\s+$/, '')} ${shared.text}` : shared.text,
        );
        setText(next);
        now.onDraft?.(next);
      }
      const media = shared.files.filter(f => /^(image|video)\//i.test(f.mime));
      const others = shared.files.filter(f => !/^(image|video)\//i.test(f.mime));
      if (others.length) now.onFiles(others, false, conversationId);
      if (media.some(isPhoto)) setReview({files: media, target: conversationId});
      else if (media.length) now.onFiles(media, false, conversationId);
    };
    const give = () => {
      const shared = takeHandOver(conversationId);
      if (shared) receive(shared);
    };
    give();
    return onHandOver(give);
  }, [conversationId]);

  async function startRecording() {
    if (starting.current || recording) return; // a double tap starts one recording
    if (inCall)
      return Alert.alert(
        'In a call',
        "You can't record a voice message during a call.",
      );
    const target = conversationId; // fixed before the permission prompt
    starting.current = true;
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted)
        return Alert.alert(
          'Microphone',
          'Allow microphone access to record a voice message.',
        );
      if (!live.current) return;
      await stopVoice(); // a voice note playing stops for the recording
      await setAudioModeAsync({allowsRecording: true, playsInSilentMode: true});
      await recorder.prepareToRecordAsync();
      recorder.record();
      setElapsed(0);
      setLevels(Array(BARS).fill(0.08));
      setRecording({started: Date.now(), conversationId: target});
    } catch {
      Alert.alert('Microphone', 'Recording could not start.');
    } finally {
      starting.current = false;
    }
  }
  async function stopRecording(cancel: boolean) {
    const current = recordingRef.current;
    if (!current) return;
    setRecording(null);
    try {
      await recorder.stop();
    } catch {
      /* already stopped */
    }
    await setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
    }).catch(() => {});
    const uri = recorder.uri;
    if (cancel || !uri || Date.now() - current.started < 800) return;
    const name = `voice-${new Date()
      .toISOString()
      .slice(0, 19)
      .replace(/[:T]/g, '-')}.m4a`;
    onFiles(
      [{uri, name, mime: 'audio/mp4', size: await sizeOf(uri)}],
      true,
      current.conversationId,
    );
  }

  async function pick(kind: 'gallery' | 'camera' | 'document') {
    setMenu(false);
    const target = conversationId;
    try {
      if (kind === 'document') {
        const result = await DocumentPicker.getDocumentAsync({
          multiple: true,
          copyToCacheDirectory: true,
        });
        if (result.canceled) return;
        onFiles(
          result.assets.map(a => ({
            uri: a.uri,
            name: a.name,
            mime: a.mimeType || 'application/octet-stream',
            size: a.size || 0,
            original: true,
          })),
          false,
          target,
        );
        return;
      }
      const options: ImagePicker.ImagePickerOptions = {
        mediaTypes: ['images', 'videos'],
        quality: 0.8,
        allowsMultipleSelection: kind === 'gallery',
        // iPhone videos go as 720p H.264, as WhatsApp sends them: a minute is about 15 MB instead
        // of 100+. Android's picker has no such option, so its videos go as they are.
        ...(Platform.OS === 'ios' && ImagePicker.VideoExportPreset
          ? {videoExportPreset: ImagePicker.VideoExportPreset.H264_1280x720}
          : {}),
      };
      if (kind === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted)
          return Alert.alert('Camera', 'Allow camera access to take a photo.');
      }
      const result =
        kind === 'camera'
          ? await ImagePicker.launchCameraAsync(options)
          : await ImagePicker.launchImageLibraryAsync(options);
      if (result.canceled) return;
      const files = await Promise.all(
        result.assets.map(async a => ({
          uri: a.uri,
          name:
            a.fileName ||
            `${a.type === 'video' ? 'video' : 'photo'}-${Date.now()}.${
              a.type === 'video' ? 'mp4' : 'jpg'
            }`,
          mime: a.mimeType || (a.type === 'video' ? 'video/mp4' : 'image/jpeg'),
          size: a.fileSize || (await sizeOf(a.uri)),
          compressed:
            a.type !== 'video' && /^image\/jpe?g$/i.test(a.mimeType || 'image/jpeg'),
        })),
      );
      // Photos open in the preview first (crop, pen, drop some); videos alone go straight.
      if (files.some(isPhoto)) setReview({files, target});
      else onFiles(files, false, target);
    } catch {
      Alert.alert('Attach', 'That file could not be opened.');
    }
  }

  function submit() {
    const body = text.replace(/\s+$/, '');
    if (!body.trim()) return;
    setLengthCut('');
    const mention = stillMentioned(body, chosen);
    if (editing) setText(draft); // an edit leaves the draft as it was
    else {
      setText('');
      onDraft?.('');
    }
    setChosen(new Map());
    onSend(body, mention);
  }

  // The "@que" being typed, and the people it could mean.
  const query =
    mentionable?.length || canMentionAll ? mentionQuery(text, cursor) : null;
  const suggestions = query
    ? [
        ...(canMentionAll && 'all'.startsWith(query.query.toLowerCase())
          ? [{user: '@all', name: 'all'} as Person]
          : []),
        ...matchPeople(mentionable || [], query.query),
      ].slice(0, 6)
    : [];
  function pickMention(person: Person) {
    if (!query) return;
    const next = insertMention(text, query.start, cursor, person.name);
    setText(next.text);
    onDraft?.(next.text);
    setChosen(new Map(chosen).set(person.user, person.name));
    setForced({start: next.cursor, end: next.cursor});
    setCursor(next.cursor);
  }

  if (disabled)
    return (
      <View style={styles.readonly}>
        <Text style={styles.readonlyText}>{disabled}</Text>
      </View>
    );
  const target = editing || replyTo;
  return (
    <View style={styles.wrap}>
      {suggestions.length ? (
        <View style={styles.suggest}>
          {suggestions.map(person => (
            <Pressable
              key={person.user}
              style={styles.suggestRow}
              onPress={() => pickMention(person)}
              accessibilityLabel={`Mention ${person.name}`}>
              {person.user === '@all' ? (
                <View style={styles.allBadge}>
                  <Ionicons name="people" size={16} color="#fff" />
                </View>
              ) : (
                <Avatar person={person} size={30} />
              )}
              <Text style={styles.suggestName} numberOfLines={1}>
                {person.user === '@all'
                  ? 'all  ·  notify everyone'
                  : person.name}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {clipPhoto && !editing && !recording ? (
        <View style={styles.clip}>
          <Pressable style={styles.clipPaste} onPress={pastePhoto} accessibilityLabel="Paste photo">
            <Ionicons name="clipboard-outline" size={18} color={BRAND.accent} />
            <Text style={styles.clipText}>Paste photo</Text>
          </Pressable>
          <Pressable hitSlop={8} accessibilityLabel="Hide" onPress={() => dismissClip()}>
            <Ionicons name="close" size={18} color={BRAND.sub} />
          </Pressable>
        </View>
      ) : null}
      {target ? (
        <View style={styles.replying}>
          <View style={{flex: 1}}>
            <Text style={styles.replyWho}>
              {editing
                ? 'Edit message'
                : target.sender === me
                ? 'You'
                : personOf(people, target.sender).name}
            </Text>
            <Text numberOfLines={1} style={styles.replyText}>
              {target.sticker
                ? 'Sticker'
                : target.kind === 'location'
                ? '📍 Location'
                : target.body || target.file?.name || 'Attachment'}
            </Text>
          </View>
          {!editing ? <ReplyThumb m={target} /> : null}
          <Pressable
            onPress={() => {
              if (editing) setText(draft); // back to the draft
              onCancel();
            }}
            accessibilityLabel="Cancel">
            <Ionicons name="close" size={22} color={BRAND.sub} />
          </Pressable>
        </View>
      ) : null}
      {lengthCut && !recording ? (
        <View style={styles.lengthNote} accessibilityLiveRegion="polite">
          <Ionicons name="information-circle-outline" size={17} color={BRAND.sub} />
          <Text style={styles.lengthText}>{lengthCut}</Text>
          <Pressable hitSlop={8} accessibilityLabel="Hide" onPress={() => setLengthCut('')}>
            <Ionicons name="close" size={17} color={BRAND.sub} />
          </Pressable>
        </View>
      ) : null}
      <View style={styles.row}>
        {recording ? (
          <View style={styles.recording}>
            <View style={styles.dot} />
            <Text style={styles.recTime}>{clock(elapsed)}</Text>
            <Waveform levels={levels} height={30} color={BRAND.danger} />
            <Pressable
              onPress={() => stopRecording(true)}
              accessibilityLabel="Discard voice message"
              style={styles.icon}>
              <Ionicons name="trash-outline" size={22} color={BRAND.danger} />
            </Pressable>
          </View>
        ) : (
          <View style={styles.box}>
            {!editing && stickers && onSticker ? (
              <Pressable
                onPress={toggleTray}
                style={styles.icon}
                accessibilityLabel={tray ? 'Keyboard' : 'Stickers'}>
                {tray ? (
                  <Ionicons name="keypad-outline" size={23} color={BRAND.accent} />
                ) : (
                  <StickerIcon size={23} color={BRAND.sub} />
                )}
              </Pressable>
            ) : null}
            {!editing ? (
              <Pressable
                onPress={() => setMenu(true)}
                style={styles.icon}
                accessibilityLabel="Attach">
                <Ionicons name="attach" size={24} color={BRAND.sub} />
              </Pressable>
            ) : null}
            <TextInput
              ref={input}
              onFocus={() => setTray(false)}
              style={[styles.input, {textAlign: isRtl(text) ? 'right' : 'left'}]}
              value={text}
              selection={forced}
              onSelectionChange={e => {
                setCursor(e.nativeEvent.selection.start);
                if (forced) setForced(undefined);
              }}
              onChangeText={changed => {
                const value = changed.length > maxLength || lengthCut ? fitted(changed) : changed;
                setText(value);
                if (!editing) onDraft?.(value);
                if (value.trim()) onTyping();
              }}
              placeholder="Message"
              placeholderTextColor={BRAND.muted}
              multiline
            />
            {!editing ? (
              <Pressable
                onPress={() => pick('camera')}
                style={styles.icon}
                accessibilityLabel="Camera">
                <Ionicons name="camera-outline" size={23} color={BRAND.sub} />
              </Pressable>
            ) : null}
          </View>
        )}
        <Pressable
          style={styles.send}
          onPress={() =>
            recording
              ? stopRecording(false)
              : text.trim() || editing
              ? submit()
              : startRecording()
          }
          accessibilityLabel={
            recording || text.trim() || editing
              ? 'Send'
              : 'Record voice message'
          }>
          <Ionicons
            name={recording || text.trim() || editing ? 'send' : 'mic'}
            size={21}
            color="#fff"
          />
        </Pressable>
      </View>
      {tray && stickers && onSticker && !editing && !recording ? (
        <StickerTray library={stickers} onSend={onSticker} onCutout={onCutout} />
      ) : null}
      <Modal
        visible={menu}
        transparent
        animationType="fade"
        onRequestClose={() => setMenu(false)}
        onDismiss={runAfterMenu}>
        <Pressable style={styles.backdrop} onPress={() => setMenu(false)}>
          <View style={styles.sheet}>
            {(
              [
                ['gallery', 'images', 'Photos & videos'],
                ['camera', 'camera', 'Camera'],
                ['document', 'document', 'Document'],
              ] as const
            ).map(([kind, icon, label]) => (
              <Pressable
                key={kind}
                style={styles.sheetRow}
                onPress={() => fromMenu(() => pick(kind))}>
                <Ionicons name={icon} size={22} color={BRAND.accent} />
                <Text style={styles.sheetText}>{label}</Text>
              </Pressable>
            ))}
            {onLocation ? (
              <Pressable
                style={styles.sheetRow}
                onPress={() => fromMenu(() => setLocating(true))}>
                <Ionicons name="location" size={22} color={BRAND.accent} />
                <Text style={styles.sheetText}>Location</Text>
              </Pressable>
            ) : null}
            {onPoll ? (
              <Pressable
                style={styles.sheetRow}
                onPress={() => fromMenu(() => setPolling(true))}>
                <Ionicons name="stats-chart" size={22} color={BRAND.accent} />
                <Text style={styles.sheetText}>Poll</Text>
              </Pressable>
            ) : null}
          </View>
        </Pressable>
      </Modal>
      {onPoll ? (
        <PollComposer
          visible={polling}
          onClose={() => setPolling(false)}
          onCreate={poll => {
            setPolling(false);
            onPoll(poll);
          }}
        />
      ) : null}
      {onLocation ? (
        <LocationSheet
          visible={locating}
          onClose={() => setLocating(false)}
          onSend={location => {
            setLocating(false);
            onLocation(location);
          }}
        />
      ) : null}
      <PhotoReview
        files={review?.files || null}
        maxLength={maxLength}
        onCancel={() => setReview(null)}
        onSend={files => {
          const target = review!.target;
          setReview(null);
          // Each file carries its own caption (PickedFile.caption).
          onFiles(files, false, target);
        }}
      />
    </View>
  );
});
const styles = StyleSheet.create({
  suggest: {
    backgroundColor: '#fff',
    marginHorizontal: 8,
    marginTop: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BRAND.line,
    overflow: 'hidden',
  },
  suggestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  suggestName: {flex: 1, color: BRAND.text, fontSize: 15},
  allBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wrap: {backgroundColor: '#f0f2f5', paddingBottom: 6},
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 6,
    paddingTop: 6,
    gap: 6,
  },
  box: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
    backgroundColor: '#fff',
    borderRadius: 24,
    paddingHorizontal: 4,
    minHeight: 46,
  },
  input: {
    flex: 1,
    fontSize: 16,
    color: BRAND.text,
    maxHeight: 130,
    paddingHorizontal: 6,
    paddingTop: 12,
    paddingBottom: 12,
  },
  icon: {padding: 10},
  send: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recording: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 24,
    paddingLeft: 16,
    minHeight: 46,
    gap: 10,
  },
  dot: {width: 10, height: 10, borderRadius: 5, backgroundColor: BRAND.danger},
  recTime: {fontVariant: ['tabular-nums'], color: BRAND.text, fontSize: 16},
  clip: {flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 10, marginHorizontal: 8, marginTop: 6, paddingLeft: 12, paddingRight: 10, height: 36, borderRadius: 18, backgroundColor: '#fff'},
  lengthNote: {flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: 8, marginTop: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#fff8e8'},
  lengthText: {flex: 1, color: BRAND.text, fontSize: 13},
  clipPaste: {flexDirection: 'row', alignItems: 'center', gap: 6},
  clipText: {color: BRAND.accent, fontWeight: '600', fontSize: 15},
  replying: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 8,
    marginTop: 6,
    padding: 8,
    borderLeftWidth: 4,
    borderLeftColor: BRAND.accent,
    backgroundColor: '#fff',
    borderRadius: 8,
  },
  replyWho: {color: BRAND.accent, fontWeight: '700', fontSize: 13},
  replyText: {color: BRAND.sub, fontSize: 13},
  readonly: {padding: 16, backgroundColor: '#f0f2f5', alignItems: 'center'},
  readonlyText: {color: BRAND.sub},
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.3)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingVertical: 10,
    paddingBottom: 30,
  },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 22,
    paddingVertical: 14,
  },
  sheetText: {fontSize: 16, color: BRAND.text},
});

import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, AppState, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import {BRAND} from '../config';
import {useMessenger} from '../store';
import {
  clearDownloads,
  downloadUpdate,
  installedApp,
  installUpdate,
  isNewer,
  type Installed,
} from '../appInstaller';
import {appName, offerName} from '../../appName';

// A failed background download tries again this much later (then at the next start).
const RETRY_MS = 5 * 60_000;
const MAX_TRIES = 3;

// "Update application": shown on Android when the panel offers a newer app (APK) and, with the
// updater, once it has downloaded in the background on Wi-Fi (appInstaller.ts). On mobile data it
// asks first and shows the size; Update then downloads and installs (100 MB is not taken quietly
// from someone's data plan).
export function AppUpdatePrompt() {
  const {messenger} = useMessenger();
  const offer = messenger.state.androidApp;
  const [installed, setInstalled] = useState<Installed | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [later, setLater] = useState(0); // the version put off until the next start
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const latest = useRef(offer);
  latest.current = offer;
  const waitingForPermission = useRef(false);
  const [wifi, setWifi] = useState(false);

  useEffect(
    () =>
      NetInfo.addEventListener(s => setWifi(!!s.isConnected && (s.type === 'wifi' || s.type === 'ethernet'))),
    [],
  );

  useEffect(() => {
    installedApp().then(setInstalled);
  }, []);

  const newer = isNewer(offer, installed);
  const code = newer ? offer.versionCode : 0;

  // Download in the background (Wi-Fi) once a newer version is offered; tidy up when there is none.
  useEffect(() => {
    if (!installed?.updater) return;
    if (!code) {
      clearDownloads();
      return;
    }
    if (!wifi) return;
    let live = true;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const attempt = () => {
      const now = latest.current;
      if (!live || !now || now.versionCode !== code) return;
      downloadUpdate(now)
        .then(p => live && setPath(p))
        .catch(() => {
          if (live && ++tries < MAX_TRIES) timer = setTimeout(attempt, RETRY_MS);
        });
    };
    attempt();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [installed, code, wifi]);

  const install = async () => {
    const now = latest.current;
    if (!now || !installed) return;
    setBusy(true);
    setNote('');
    try {
      let file = path;
      if (installed.updater && !file) {
        setNote('Downloading the update…');
        file = await downloadUpdate(now);
        setPath(file);
        setNote('');
      }
      const result = await installUpdate(now, installed, file);
      if (result === 'needs-permission') {
        waitingForPermission.current = true;
        setNote(`Turn on "Allow from this source" for ${appName()}, then come back. The update continues by itself.`);
      } else if (result === 'browser')
        setNote('The update is downloading in your browser. When it finishes, open the file and tap Install.');
      else if (typeof result === 'object') setNote(result.problem);
    } catch (error: any) {
      setNote(error?.message || "Couldn't open the installer. Try again.");
    } finally {
      setBusy(false);
    }
  };

  // Back from Android's "Install unknown apps" switch: carry on with the install.
  useEffect(() => {
    const sub = AppState.addEventListener('change', s => {
      if (s === 'active' && waitingForPermission.current) {
        waitingForPermission.current = false;
        install();
      }
    });
    return () => sub.remove();
  });

  const ready = !!installed && (!installed.updater || !!path || !wifi);
  if (!newer || !ready || later === code) return null;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => setLater(code)}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text style={styles.title}>Update application</Text>
          <Text style={styles.body}>
            {offerName(offer.versionCode)} {offer.versionName} is ready
            {path ? '' : ` (${Math.round(offer.size / 1024 / 1024)} MB download)`}. Your chats and
            sign-in stay as they are.
          </Text>
          {offer.notes ? <Text style={styles.notes}>{offer.notes}</Text> : null}
          {note ? <Text style={styles.note}>{note}</Text> : null}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setLater(code)}
              style={({pressed}) => [styles.button, pressed && styles.pressed]}>
              <Text style={styles.later}>Later</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={install}
              style={({pressed}) => [styles.button, styles.primary, pressed && styles.pressed]}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.update}>Update</Text>}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: 24},
  card: {width: '100%', maxWidth: 380, backgroundColor: BRAND.card, borderRadius: 16, padding: 20, gap: 10},
  title: {fontSize: 19, fontWeight: '700', color: BRAND.text},
  body: {fontSize: 15, lineHeight: 21, color: BRAND.text},
  notes: {fontSize: 14, lineHeight: 20, color: '#54656f'},
  note: {fontSize: 14, lineHeight: 20, color: BRAND.accent},
  actions: {flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 6},
  button: {minWidth: 96, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, alignItems: 'center'},
  primary: {backgroundColor: BRAND.navy},
  pressed: {opacity: 0.7},
  later: {fontSize: 15, fontWeight: '600', color: BRAND.navy},
  update: {fontSize: 15, fontWeight: '700', color: '#fff'},
});

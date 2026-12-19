import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, AppState, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import {BRAND} from '../config';
import {useMessenger} from '../store';
import {
  clearDownloads,
  downloadProgress,
  downloadUpdate,
  installedApp,
  installUpdate,
  isNewer,
  watchDownload,
  type Installed,
  type Progress,
} from '../appInstaller';
import {appName, offerName} from '../../appName';
import {dirStyle, t} from '../i18n';

// A failed background download tries again this much later (then at the next start).
const RETRY_MS = 5 * 60_000;
const MAX_TRIES = 3;
// After Update opens Android's installer, the button stays busy this long: the installer takes a
// moment to appear, and a second tap meanwhile would open it twice.
const OPENING_MS = 6_000;
// The first builds (no updater) download in the browser, which shows nothing in this app: Update
// stays locked this long ("Downloading in browser…") so a second tap doesn't start another 100 MB.
export const BROWSER_LOCK_MS = 3 * 60_000;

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
  const [progress, setProgress] = useState<Progress | null>(null);
  // When Update sent this version to the browser (first builds): {code, at}.
  const [browser, setBrowser] = useState<{code: number; at: number} | null>(null);
  const [, setTick] = useState(0);

  useEffect(() => watchDownload(setProgress), []);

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

  const running = useRef(false);
  const install = async () => {
    const now = latest.current;
    if (!now || !installed || running.current) return;
    // Already downloading in the browser: another tap would only start it again.
    if (browser && browser.code === now.versionCode && Date.now() - browser.at < BROWSER_LOCK_MS) return;
    running.current = true;
    setBusy(true);
    setNote('');
    let holdMs = 0;
    try {
      let file = path;
      if (installed.updater && !file) {
        file = await downloadUpdate(now);
        setPath(file);
      }
      const result = await installUpdate(now, installed, file);
      if (result === 'needs-permission') {
        waitingForPermission.current = true;
        setNote(t('update.allow.source', {app: appName()}));
      } else if (result === 'browser') {
        setBrowser({code: now.versionCode, at: Date.now()});
        setNote(t('update.in.browser', {n: Math.round(now.size / 1024 / 1024)}));
        // Unlock "Download again" when the lock runs out.
        setTimeout(() => setTick(n => n + 1), BROWSER_LOCK_MS + 500);
      } else if (typeof result === 'object') setNote(result.problem);
      else {
        setNote(t('update.opening'));
        holdMs = OPENING_MS;
      }
    } catch (error: any) {
      setNote(error?.message || t('update.installer.failed'));
    } finally {
      const done = () => {
        running.current = false;
        setBusy(false);
      };
      if (holdMs) setTimeout(done, holdMs);
      else done();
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
  // Required (the panel marks a release as needed for calls): no Later, no dismissing.
  const required = !!offer?.required;
  if (!newer || !ready || (later === code && !required)) return null;
  const inBrowser = !!browser && browser.code === code && Date.now() - browser.at < BROWSER_LOCK_MS;
  const sentToBrowser = !!browser && browser.code === code;
  const step = busy && progress ? downloadProgress(progress) : null;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => !required && setLater(code)}>
      <View style={[styles.backdrop, dirStyle()]}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text style={styles.title}>{t('update.title')}</Text>
          <Text style={styles.body}>
            {t('update.ready', {name: offerName(offer.versionCode), version: offer.versionName})}
            {path ? '' : t('update.size', {n: Math.round(offer.size / 1024 / 1024)})}
            {t('update.keeps')}
          </Text>
          {required ? <Text style={styles.note}>{t('update.required')}</Text> : null}
          {offer.notes ? <Text style={styles.notes}>{offer.notes}</Text> : null}
          {step ? (
            <View accessible accessibilityRole="progressbar" accessibilityValue={{min: 0, max: 100, now: step.percent}}>
              <View style={styles.track}>
                <View style={[styles.bar, {width: `${step.percent}%`}]} />
              </View>
              <Text style={styles.progress}>
                {t('update.progress', {percent: step.percent, got: step.gotMb, total: step.totalMb})}
              </Text>
            </View>
          ) : null}
          {note ? <Text style={styles.note}>{note}</Text> : null}
          <View style={styles.actions}>
            {required ? null : (
              <Pressable
                accessibilityRole="button"
                onPress={() => setLater(code)}
                style={({pressed}) => [styles.button, pressed && styles.pressed]}
                testID="update-later">
                <Text style={styles.later}>{t('update.later')}</Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{disabled: busy || inBrowser, busy}}
              disabled={busy || inBrowser}
              onPress={install}
              style={({pressed}) => [styles.button, styles.primary, (busy || inBrowser) && styles.waiting, pressed && styles.pressed]}>
              {busy && !step ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.update}>
                  {step
                    ? t('update.downloading')
                    : inBrowser
                      ? t('update.browser.busy')
                      : sentToBrowser
                        ? t('update.again')
                        : t('update.now')}
                </Text>
              )}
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
  waiting: {opacity: 0.6},
  track: {height: 6, borderRadius: 3, backgroundColor: '#e4e8eb', overflow: 'hidden'},
  bar: {height: 6, borderRadius: 3, backgroundColor: BRAND.navy},
  progress: {fontSize: 13, color: '#54656f', marginTop: 6},
  pressed: {opacity: 0.7},
  later: {fontSize: 15, fontWeight: '600', color: BRAND.navy},
  update: {fontSize: 15, fontWeight: '700', color: '#fff'},
});

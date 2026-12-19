import React, {useEffect, useRef, useState} from 'react';
import {AppState, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import * as Updates from 'expo-updates';
import {BRAND} from '../config';
import {dirStyle, t} from '../i18n';
import {manifestUpdateNumber, UPDATE_NUMBER} from '../release';

// When the app comes back to the screen, it checks for a new silent update at most this often.
// expo-updates already checks on every cold start; this also catches phones that stay open for days.
export const RECHECK_MS = 15 * 60_000;

type UpdatesApi = {
  isEnabled: boolean;
  checkForUpdateAsync: () => Promise<{isAvailable: boolean}>;
  fetchUpdateAsync: () => Promise<unknown>;
  reloadAsync: () => Promise<void>;
};

// Downloads a new silent update in the background when the app returns to the screen (throttled).
// Never throws: a failed check is retried the next time.
export function makeUpdateChecker(api: UpdatesApi, now: () => number = Date.now) {
  let last = 0;
  let running = false;
  return async function check() {
    if (!api.isEnabled || running || now() - last < RECHECK_MS) return;
    running = true;
    last = now();
    try {
      const result = await api.checkForUpdateAsync();
      if (result.isAvailable) await api.fetchUpdateAsync();
    } catch {
      // offline or the update server is busy: try again later
    } finally {
      running = false;
    }
  };
}

// "New update downloaded": shown once a silent (EAS) update has downloaded and waits for the next
// start. It tells people to close the app fully and open it again, or restarts the app for them.
export function SilentUpdateNotice({api = Updates as unknown as UpdatesApi}: {api?: UpdatesApi}) {
  const {isUpdatePending, downloadedUpdate} = Updates.useUpdates();
  const id = downloadedUpdate?.updateId ?? (isUpdatePending ? 'pending' : '');
  // Which update is waiting ("Update 43"), and which one runs now, when the updates carry their number.
  const next = manifestUpdateNumber(downloadedUpdate);
  const [closed, setClosed] = useState('');
  const check = useRef(makeUpdateChecker(api)).current;

  useEffect(() => {
    const sub = AppState.addEventListener('change', s => {
      if (s === 'active') check();
    });
    return () => sub.remove();
  }, [check]);

  if (!isUpdatePending || !id || closed === id) return null;
  const restart = () => {
    setClosed(id);
    api.reloadAsync().catch(() => {});
  };
  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => setClosed(id)}>
      <View style={[styles.backdrop, dirStyle()]}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text style={styles.title}>{t('ota.title')}</Text>
          {next != null ? (
            <Text style={styles.number}>
              {UPDATE_NUMBER != null && UPDATE_NUMBER !== next
                ? t('ota.number.from', {n: next, current: UPDATE_NUMBER})
                : t('ota.number', {n: next})}
            </Text>
          ) : null}
          <Text style={styles.body}>{t('ota.body')}</Text>
          <Text style={styles.steps}>{t('ota.steps')}</Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setClosed(id)}
              style={({pressed}) => [styles.button, pressed && styles.pressed]}
              testID="ota-ok">
              <Text style={styles.later}>{t('ota.ok')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={restart}
              style={({pressed}) => [styles.button, styles.primary, pressed && styles.pressed]}>
              <Text style={styles.now}>{t('ota.restart')}</Text>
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
  number: {fontSize: 14, fontWeight: '600', color: BRAND.navy},
  body: {fontSize: 15, lineHeight: 21, color: BRAND.text},
  steps: {fontSize: 14, lineHeight: 21, color: '#54656f'},
  actions: {flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 6},
  button: {minWidth: 96, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, alignItems: 'center'},
  primary: {backgroundColor: BRAND.navy},
  pressed: {opacity: 0.7},
  later: {fontSize: 15, fontWeight: '600', color: BRAND.navy},
  now: {fontSize: 15, fontWeight: '700', color: '#fff'},
});

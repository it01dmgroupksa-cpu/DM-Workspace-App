import React, {useEffect, useState, useSyncExternalStore} from 'react';
import {ActivityIndicator, Alert, Linking, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {BRAND} from '../config';
import {
  EXCUSE_MIN,
  fleetAlerts,
  fleetLink,
  fleetRow,
  fleetStateOf,
  fleetText,
  fleetTime,
  fleetVersion,
  isDone,
  loadFleetStatus,
  onFleetChange,
  reviewFleet,
  stateText,
  type FleetAlert,
  type FleetBatch,
  type FleetReview,
} from '../fleet';
import {openInMaps} from '../location';
import {language} from '../i18n';
import type {Message} from '../types';

// A Fleet Alerts card from ERP's Vehicle Tracking job: one row per new alert, with Call driver,
// Map, Reviewed and Excuse (a reason is required). Reviewed / Excuse run in ERP as this
// employee (the Fleet Monitor role); rows already done show their state from ERP.
// Same card as ERP's /messenger. Wording follows Messenger's language (English / Arabic).
export function FleetCard({m}: {m: Message}) {
  const batch = m.approval as unknown as FleetBatch;
  const alerts = fleetAlerts(batch);
  const lang = language();
  const t = fleetText(lang);
  const ar = lang === 'ar';
  const link = fleetLink(batch);
  useSyncExternalStore(onFleetChange, fleetVersion);
  const names = alerts.map(a => a.name).join('\n');
  useEffect(() => {
    if (names) loadFleetStatus(names.split('\n'));
  }, [names]);
  const dir = ar ? styles.rtlText : null;
  return (
    <View style={[styles.card, ar ? styles.rtl : styles.ltr]}>
      <View style={styles.head}>
        <Text style={[styles.title, dir]}>🚗 {t.title}</Text>
        <Text style={styles.meta}>
          {alerts.length} {t.fresh}
          {batch.at ? ` · ${fleetTime(batch.at)}` : ''}
        </Text>
      </View>
      {alerts.map(a => (
        <FleetRow key={a.name} a={a} />
      ))}
      {link ? (
        <Pressable onPress={() => Linking.openURL(link).catch(() => {})} accessibilityRole="link">
          <Text style={[styles.open, dir]}>{t.open}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function FleetRow({a}: {a: FleetAlert}) {
  const lang = language();
  const t = fleetText(lang);
  const ar = lang === 'ar';
  const dir = ar ? styles.rtlText : null;
  const v = fleetRow(a, lang);
  const st = fleetStateOf(a.name);
  const done = isDone(st);
  const [busy, setBusy] = useState(false);
  const [excusing, setExcusing] = useState(false);
  const [reason, setReason] = useState('');

  async function review(status: FleetReview) {
    setBusy(true);
    try {
      await reviewFleet(a.name, status, status === 'Excused' ? reason : '', lang);
      setExcusing(false);
    } catch (e: any) {
      Alert.alert(t.notDone, e?.message || t.tryAgain);
    } finally {
      setBusy(false);
    }
  }
  const map = () => v.at && openInMaps(v.at).catch((e: any) => Alert.alert(t.notDone, e?.message || t.tryAgain));

  return (
    <View style={[styles.row, {borderStartColor: v.colour}, done && styles.done]} testID={`fleet-row-${a.name}`}>
      <View style={styles.top}>
        {v.plate ? (
          <View style={styles.plate}>
            <View style={styles.ksa}>
              <Text style={styles.ksaText}>KSA</Text>
            </View>
            <Text style={styles.plateText}>{v.plate}</Text>
          </View>
        ) : null}
        <View style={styles.sig}>
          <Text style={[styles.sigText, {color: v.colour}, dir]}>{v.label}</Text>
          {v.when ? <Text style={[styles.small, dir]}>{v.when}</Text> : null}
        </View>
      </View>
      <Text style={[styles.info, dir]}>
        <Text style={styles.bold}>{v.driver}</Text>
        {v.model ? ` · ${v.model}` : ''}
      </Text>
      <View style={styles.whereRow}>
        <Text style={[styles.pill, v.home && styles.home]}>{v.place}</Text>
        {v.address ? <Text style={[styles.small, styles.flex, dir]}>{v.address}</Text> : null}
      </View>
      {v.details ? <Text style={[styles.small, dir]}>{v.details}</Text> : null}
      {done && st ? <Text style={[styles.small, dir]}>{stateText(st, lang)}</Text> : null}

      {busy ? (
        <ActivityIndicator color={BRAND.accent} style={styles.busy} />
      ) : excusing ? (
        <View>
          <TextInput
            style={[styles.input, ar ? styles.rtlInput : null]}
            placeholder={t.reasonPlaceholder}
            placeholderTextColor={BRAND.muted}
            value={reason}
            onChangeText={setReason}
            multiline
            maxLength={500}
            autoFocus
          />
          <View style={styles.actions}>
            <Pressable
              style={[styles.button, reason.trim().length < EXCUSE_MIN && styles.disabled]}
              disabled={reason.trim().length < EXCUSE_MIN}
              onPress={() => review('Excused')}
              accessibilityLabel={t.excuseThis}>
              <Text style={styles.buttonText}>{t.excuseThis}</Text>
            </Pressable>
            <Pressable style={styles.plain} onPress={() => setExcusing(false)}>
              <Text style={styles.plainText}>{t.cancel}</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          {v.phone ? (
            <Pressable style={styles.outline} onPress={() => Linking.openURL(`tel:${v.phone}`).catch(() => {})} accessibilityLabel={t.call}>
              <Text style={styles.outlineText}>{t.call}</Text>
            </Pressable>
          ) : null}
          {v.at ? (
            <Pressable style={styles.outline} onPress={map} accessibilityLabel={t.map}>
              <Text style={styles.outlineText}>{t.map}</Text>
            </Pressable>
          ) : null}
          {!done ? (
            <Pressable style={styles.button} onPress={() => review('Reviewed')} accessibilityLabel={t.reviewed}>
              <Text style={styles.buttonText}>{t.reviewed}</Text>
            </Pressable>
          ) : null}
          {!done ? (
            <Pressable style={styles.outline} onPress={() => setExcusing(true)} accessibilityLabel={t.excuse}>
              <Text style={styles.outlineText}>{t.excuse}</Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: BRAND.card,
    borderColor: BRAND.line,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginVertical: 4,
    marginHorizontal: 10,
    alignSelf: 'center',
    width: '94%',
    gap: 8,
  },
  ltr: {direction: 'ltr'},
  rtl: {direction: 'rtl'},
  rtlText: {writingDirection: 'rtl', textAlign: 'left'},
  rtlInput: {writingDirection: 'rtl', textAlign: 'right'},
  head: {flexDirection: 'row', alignItems: 'center', gap: 6},
  title: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 15},
  meta: {color: BRAND.muted, fontSize: 12},
  row: {
    borderWidth: 1,
    borderColor: BRAND.line,
    borderStartWidth: 4,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    gap: 4,
  },
  done: {opacity: 0.7},
  top: {flexDirection: 'row', alignItems: 'center', gap: 10},
  // A Saudi number plate: a blue KSA strip, then the number, black on white.
  plate: {flexDirection: 'row', alignItems: 'stretch', backgroundColor: '#fff', borderWidth: 2, borderColor: '#14191c', borderRadius: 6, overflow: 'hidden', direction: 'ltr'},
  ksa: {backgroundColor: '#2456a6', justifyContent: 'center', paddingHorizontal: 2},
  ksaText: {color: '#fff', fontSize: 6.5, fontWeight: '700', letterSpacing: 0.4},
  plateText: {color: '#111', fontSize: 15, fontWeight: '700', letterSpacing: 1, paddingHorizontal: 8, paddingVertical: 4},
  sig: {flex: 1, minWidth: 0},
  sigText: {fontWeight: '700', fontSize: 14},
  small: {color: BRAND.muted, fontSize: 12},
  flex: {flex: 1},
  bold: {fontWeight: '700'},
  info: {color: BRAND.text, fontSize: 13},
  whereRow: {flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap'},
  pill: {fontSize: 11, color: BRAND.text, borderWidth: 1, borderColor: BRAND.line, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1, overflow: 'hidden'},
  home: {borderColor: '#d97706', color: '#d97706'},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4},
  button: {backgroundColor: BRAND.accent, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6},
  buttonText: {color: '#fff', fontWeight: '600', fontSize: 13},
  disabled: {opacity: 0.5},
  outline: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6},
  outlineText: {color: BRAND.text, fontWeight: '600', fontSize: 13},
  plain: {paddingHorizontal: 12, paddingVertical: 6},
  plainText: {color: BRAND.sub},
  input: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 8, padding: 8, marginTop: 6, minHeight: 50, color: BRAND.text},
  open: {color: BRAND.accent, fontWeight: '600', marginTop: 2},
  busy: {marginTop: 6, alignSelf: 'flex-start'},
});

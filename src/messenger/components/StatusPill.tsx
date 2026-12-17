import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {autoQueueSize, autoStatusSupported, backgroundPermission, onAutoQueueChange} from '../autoStatus';
import {autoSeen, loadAutoSeen, markAutoSeen, onAutoSeen} from '../autoSeen';
import {BRAND} from '../config';
import {time} from '../format';
import {dirStyle, mirror, t, type StringKey} from '../i18n';
import {
  BACK,
  lookOf,
  LOOK,
  NoLocation,
  tapLocation,
  UNDO_MS,
  useStaffStatus,
  workOf,
  type StaffAction,
  type StaffState,
  type StaffStatus,
} from '../staffStatus';
import type {MessageLocation} from '../types';
import {AutoStatusConsent} from './AutoStatusConsent';

// The staff status pill (design: claude.ai artifact D9nGH3WKZt1suo69KvZtVo). Eight buttons in one
// pill: every pair is "out, then in", so in the office the pill offers "Step out for…" and out of the
// office it offers only the way back. Usage in the chat list:
//   const st = useStatusPill(true);
//   header: {st.pill}   under the tabs: {st.strip}   last child of the screen: {st.overlay}
// Automatic status (designs Main, OfficeBreak, Lunch, Offline, Consent): an automatic change shows a
// small marker on the pill and a card under the strip with "Not right" (and Work errand / Yes, at lunch
// where they fit); the sheet gets an "Automatic status" row and the count of zone changes still queued.

type Icon = React.ComponentProps<typeof Ionicons>['name'];
const ICON: Record<StaffAction, Icon> = {
  lunch_out: 'restaurant-outline',
  lunch_in: 'restaurant-outline',
  break_out: 'cafe-outline',
  break_in: 'cafe-outline',
  prayer_out: 'moon-outline',
  prayer_in: 'moon-outline',
  market_out: 'storefront-outline',
  collection_out: 'wallet-outline',
  office_in: 'business-outline',
};
const actionText = (a: StaffAction) => t(`st.a.${a}` as StringKey);
const STATE_KEY: Record<StaffState, StringKey> = {
  office: 'st.in.office',
  lunch: 'st.lunch',
  break: 'st.break',
  prayer: 'st.prayer',
  market: 'st.market',
  collection: 'st.collection',
  market_prayer: 'st.prayer',
  collection_prayer: 'st.prayer',
  market_lunch: 'st.lunch',
  collection_lunch: 'st.lunch',
};
const OFFICE_DOT = '#47cd89';

// iOS can't present a Modal while another is still sliding away: the consent screen waits for
// the sheet to close (its onDismiss), with a timer in case that never comes.
const SHEET_CLOSE_MS = 700;

// Which card an automatic change gets: lunch asks, a Break out offers Work errand, the rest just tell.
type AutoCard = {batchId: string; kind: 'lunch' | 'break' | 'plain'; title: string; body: string};
function autoCardOf(status: StaffStatus): AutoCard | null {
  const la = status.lastAuto;
  if (!la || la.reason === 'corrected') return null;
  const at = time(la.at);
  if (la.action === 'lunch_out' && (status.state === 'lunch' || status.state.endsWith('_lunch')))
    return {batchId: la.batchId, kind: 'lunch', title: t('sa.card.lunch.title'), body: t('sa.card.lunch.body', {time: at})};
  const title = t('st.tapped', {action: actionText(la.action), time: at});
  if (la.action === 'break_out' && status.state === 'break')
    return {batchId: la.batchId, kind: 'break', title, body: t('sa.card.break.body')};
  const body =
    la.reason === 'left_home'
      ? t('sa.card.left.home')
      : la.reason === 'reached_office' || la.action === 'office_in'
        ? t('sa.card.reached.office')
        : t('sa.card.left.office');
  return {batchId: la.batchId, kind: 'plain', title, body};
}

export function useStatusPill(enabled: boolean) {
  const {status, tap, undo, reject, answer, consent} = useStaffStatus(enabled);
  const [open, setOpen] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const consentAfterSheet = useRef(false);
  // Consented, but the phone no longer lets Durar use the location in the background.
  const [perm, setPerm] = useState<'granted' | 'foreground-only' | 'denied' | null>(null);
  const [answering, setAnswering] = useState<string | null>(null);
  const [, setSeenTick] = useState(0);
  const [queued, setQueued] = useState(0);
  // Old app builds lack the native geofencing module: nothing automatic shows there.
  const [supported] = useState(() => {
    try {
      return autoStatusSupported();
    } catch {
      return false;
    }
  });
  const [busy, setBusy] = useState<StaffAction | null>(null);
  const [undoBar, setUndoBar] = useState<{id: string; text: string; located: boolean} | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const insets = useSafeAreaInsets();
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  // Batches already answered here or from a notice, so their card doesn't come back on the next read.
  useEffect(() => {
    let alive = true;
    loadAutoSeen().then(() => alive && setSeenTick(n => n + 1));
    const off = onAutoSeen(() => alive && setSeenTick(n => n + 1));
    return () => {
      alive = false;
      off();
    };
  }, []);
  // Read when the sheet opens and when the person comes back (from Settings, say).
  const consented = supported && !!status?.auto?.available && status.auto.consented;
  useEffect(() => {
    if (!enabled || !consented) return;
    let alive = true;
    const check = () =>
      backgroundPermission()
        .then(p => alive && setPerm(p))
        .catch(() => {});
    check();
    const sub = AppState.addEventListener('change', s => s === 'active' && check());
    return () => {
      alive = false;
      sub.remove();
    };
  }, [enabled, consented, open]);
  // Zone changes saved while offline (design Offline): the sheet shows how many wait to be sent.
  useEffect(() => {
    if (!enabled || !supported) return;
    let alive = true;
    autoQueueSize()
      .then(n => alive && setQueued(n))
      .catch(() => {});
    let off: (() => void) | undefined;
    try {
      off = onAutoQueueChange(n => alive && setQueued(n));
    } catch {
      off = undefined;
    }
    return () => {
      alive = false;
      off?.();
    };
  }, [enabled, supported]);

  // Asks once when the location can't be found: save without it, or cancel the tap.
  const withoutLocation = (reason: string) =>
    new Promise<boolean>(resolve =>
      Alert.alert(t('st.loc.title'), reason || t('st.loc.failed'), [
        {text: t('cancel'), style: 'cancel', onPress: () => resolve(false)},
        {text: t('st.loc.save.without'), onPress: () => resolve(true)},
      ], {cancelable: true, onDismiss: () => resolve(false)}),
    );

  const press = useCallback(
    async (action: StaffAction) => {
      if (busy) return;
      setBusy(action);
      try {
        let location: MessageLocation | undefined;
        try {
          location = await tapLocation();
        } catch (error) {
          if (!(error instanceof NoLocation)) throw error;
          if (!(await withoutLocation(error.message))) return;
        }
        const next = await tap(action, location);
        setOpen(false);
        if (timer.current) clearTimeout(timer.current);
        if (next.last)
          setUndoBar({
            id: next.last.id,
            located: !!location,
            text: t('st.tapped', {action: actionText(action), time: time(next.last.at)}),
          });
        timer.current = setTimeout(() => setUndoBar(null), UNDO_MS);
      } catch (error: any) {
        Alert.alert(actionText(action), String(error?.message || error));
      } finally {
        setBusy(null);
      }
    },
    [busy, tap],
  );
  const takeBack = useCallback(async () => {
    if (!undoBar) return;
    const id = undoBar.id;
    setUndoBar(null);
    try {
      await undo(id);
    } catch (error: any) {
      Alert.alert(t('st.undo.title'), String(error?.message || error));
    }
  }, [undo, undoBar]);

  // "Not right", "Work errand", "Yes, at lunch", "OK" on an automatic change.
  const respond = async (card: AutoCard, reply: 'reject' | 'yes' | 'errand' | 'ok', label: string) => {
    if (answering) return;
    if (reply === 'ok') {
      await markAutoSeen(card.batchId);
      return;
    }
    setAnswering(reply);
    try {
      if (reply === 'reject') await reject(card.batchId);
      else await answer(card.batchId, reply);
      await markAutoSeen(card.batchId);
    } catch (error: any) {
      Alert.alert(label, String(error?.message || error));
    } finally {
      setAnswering(null);
    }
  };

  if (!enabled || !status) return {pill: null, strip: null, overlay: null};

  const state = status.state;
  const look = lookOf(state);
  const back = BACK[state];
  const since = status.since ? time(status.since) : '';
  // A state this app doesn't know yet (a newer panel) shows as "In office" rather than crashing.
  const stateName = t(STATE_KEY[state] ?? 'st.in.office');
  const pillText = look ? `${stateName} · ${since}` : stateName;
  const others = status.allowed.filter(a => a !== back);
  const auto = supported && status.auto?.available ? status.auto : null;
  // The status was set automatically and the panel is still doing so: say how the way back happens.
  const isAuto = !!auto && !!status.lastAuto && status.lastAuto.reason !== 'corrected';
  const card = supported ? autoCardOf(status) : null;
  const showCard = card && !autoSeen(card.batchId) ? card : null;
  const autoSub: StringKey | null = !isAuto || !auto?.tracking
    ? null
    : back === 'office_in'
      ? 'sa.back.office'
      : back === 'break_in'
        ? 'sa.back.break'
        : back === 'lunch_in' && status.lastAuto?.reason === 'home_lunch'
          ? 'sa.back.lunch'
          : null;
  const outOn = workOf(state);
  const work: StaffAction | null = status.allowed.includes('market_out')
    ? 'market_out'
    : status.allowed.includes('collection_out')
      ? 'collection_out'
      : null;
  const breaks = (['lunch_out', 'break_out', 'prayer_out'] as StaffAction[]).filter(a => status.allowed.includes(a));
  const workLook = work === 'market_out' ? LOOK.market : LOOK.collection;
  const workSub =
    work === 'market_out'
      ? status.reportsTo
        ? t('st.market.sub.name', {name: status.reportsTo})
        : t('st.market.sub')
      : t('st.collection.sub');

  const pill = (
    <Pressable
      onPress={() => setOpen(true)}
      hitSlop={4}
      style={[
        styles.pill,
        look
          ? {backgroundColor: look.bg, borderColor: look.bg}
          : {backgroundColor: 'rgba(255,255,255,0.12)', borderColor: 'rgba(255,255,255,0.28)'},
      ]}
      accessibilityRole="button"
      accessibilityLabel={t('st.pill.a11y', {state: pillText})}>
      <View style={[styles.dot, {backgroundColor: look ? look.dot : OFFICE_DOT}]} />
      <Text numberOfLines={1} style={[styles.pillText, {color: look ? look.fg : '#fff'}]}>
        {pillText}
      </Text>
      {isAuto && look ? (
        <Ionicons name="navigate" size={13} color={look ? look.fg : '#fff'} accessibilityLabel={t('sa.auto.a11y')} />
      ) : null}
      <Ionicons name="chevron-down" size={14} color={look ? look.fg : '#fff'} />
    </Pressable>
  );

  const answerBtn = (c: AutoCard, reply: 'reject' | 'yes' | 'errand' | 'ok', key: StringKey, primary: boolean) => (
    <Pressable
      key={reply}
      onPress={() => respond(c, reply, t(key))}
      disabled={!!answering}
      style={[styles.cardBtn, primary ? styles.cardBtnPrimary : styles.cardBtnPlain]}
      accessibilityRole="button">
      {answering === reply ? (
        <ActivityIndicator size="small" color={primary ? '#fff' : BRAND.accent} />
      ) : (
        <Text style={[styles.cardBtnText, {color: primary ? '#fff' : BRAND.accent}]}>{t(key)}</Text>
      )}
    </Pressable>
  );
  // The automatic change's card (designs Main / OfficeBreak / Lunch), under the strip.
  const autoCard = showCard ? (
    <View style={styles.card} accessibilityLabel={t('sa.card.a11y')} accessibilityLiveRegion="polite">
      <View style={[styles.cardHead, dirStyle()]}>
        <Ionicons name="navigate" size={14} color={BRAND.accent} />
        <Text style={styles.cardTitle} numberOfLines={1}>
          {showCard.title}
        </Text>
        <Text style={styles.cardTag}>{t('sa.auto')}</Text>
      </View>
      <Text style={styles.cardBody}>{showCard.body}</Text>
      <View style={[styles.cardBtns, dirStyle()]}>
        {showCard.kind === 'lunch'
          ? [answerBtn(showCard, 'reject', 'sa.btn.lunch.no', false), answerBtn(showCard, 'yes', 'sa.btn.lunch.yes', true)]
          : showCard.kind === 'break'
            ? [
                answerBtn(showCard, 'reject', 'sa.btn.not.right', false),
                answerBtn(showCard, 'errand', 'sa.btn.errand', false),
                answerBtn(showCard, 'yes', 'sa.btn.break.yes', true),
              ]
            : [answerBtn(showCard, 'reject', 'sa.btn.not.right', false), answerBtn(showCard, 'ok', 'sa.btn.ok', true)]}
      </View>
    </View>
  ) : null;

  const statusStrip =
    look && back ? (
      <View style={[styles.strip, {backgroundColor: look.bg}, dirStyle()]} accessibilityLiveRegion="polite">
        <View style={[styles.dot, {backgroundColor: look.dot, width: 10, height: 10}]} />
        <View style={styles.flex}>
          <Text style={[styles.stripTitle, {color: look.fg}]} numberOfLines={1}>
            {t(isAuto ? 'sa.since.auto' : 'st.since', {state: stateName, time: since})}
          </Text>
          {autoSub ? (
            <Text style={[styles.stripSub, {color: look.fg}]} numberOfLines={2}>
              {t(autoSub)}
            </Text>
          ) : status.workSince && outOn ? (
            <Text style={[styles.stripSub, {color: look.fg}]} numberOfLines={1}>
              {t('st.from.work', {state: t(outOn === 'market' ? 'st.market' : 'st.collection'), time: time(status.workSince)})}
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={() => press(back)}
          disabled={!!busy}
          style={[styles.stripBtn, {backgroundColor: look.fg}]}
          accessibilityRole="button">
          {busy === back ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <Text style={styles.stripBtnText}>{actionText(back)}</Text>
          )}
        </Pressable>
      </View>
    ) : null;
  const strip =
    statusStrip || autoCard ? (
      <>
        {statusStrip}
        {autoCard}
      </>
    ) : null;

  // "Automatic status" in the sheet: On (tracking now) / On (waits for check-in) / Off, or On but
  // the phone took back "Allow all the time" (the phone then reports nothing: say so).
  const needsPermission = !!auto?.consented && perm !== null && perm !== 'granted';
  const autoValue: StringKey | null = !auto
    ? null
    : !auto.consented
      ? 'sa.row.off'
      : needsPermission
        ? 'sa.row.perm'
        : auto.tracking
          ? 'sa.row.on'
          : 'sa.row.waiting';
  const showConsent = () => {
    if (!consentAfterSheet.current) return;
    consentAfterSheet.current = false;
    setConsentOpen(true);
  };
  const openAuto = () => {
    if (!auto) return;
    if (!auto.consented || needsPermission) {
      setOpen(false);
      if (Platform.OS === 'ios') {
        consentAfterSheet.current = true;
        setTimeout(showConsent, SHEET_CLOSE_MS);
      } else setConsentOpen(true);
      return;
    }
    Alert.alert(t('sa.off.title'), t('sa.off.body'), [
      {text: t('cancel'), style: 'cancel'},
      {
        text: t('sa.off.btn'),
        style: 'destructive',
        onPress: () => {
          consent(false).catch((error: any) => Alert.alert(t('sa.row.title'), String(error?.message || error)));
        },
      },
    ]);
  };
  const autoRow = autoValue ? (
    <>
      <Pressable onPress={openAuto} style={[styles.autoRow, dirStyle()]} accessibilityRole="button" testID="sa-row">
        <View style={styles.autoIcon}>
          <Ionicons name="navigate-outline" size={18} color={BRAND.accent} />
        </View>
        <View style={styles.flex}>
          <Text style={styles.autoTitle}>{t('sa.row.title')}</Text>
          <Text
            style={[
              styles.autoSub,
              needsPermission ? {color: '#b42318'} : auto?.consented ? {color: '#05603a'} : null,
            ]}>
            {t(autoValue)}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={BRAND.muted} style={mirror()} />
      </Pressable>
      {queued > 0 ? (
        <View style={[styles.queue, dirStyle()]} accessibilityLiveRegion="polite">
          <Ionicons name="cloud-offline-outline" size={18} color="#93370d" />
          <View style={styles.flex}>
            <Text style={styles.queueTitle}>{t('sa.queue.title', {n: queued})}</Text>
            <Text style={styles.queueSub}>{t('sa.queue.sub')}</Text>
          </View>
        </View>
      ) : null}
    </>
  ) : null;

  const tile = (a: StaffAction, l: {bg: string; fg: string}) => (
    <Pressable
      key={a}
      onPress={() => press(a)}
      disabled={!!busy}
      style={[styles.tile, {backgroundColor: l.bg}]}
      accessibilityRole="button">
      {busy === a ? (
        <ActivityIndicator color={l.fg} />
      ) : (
        <Ionicons name={ICON[a]} size={26} color={l.fg} />
      )}
      <Text style={[styles.tileText, {color: l.fg}]} numberOfLines={1}>
        {actionText(a)}
      </Text>
    </Pressable>
  );
  const breakLook = (a: StaffAction) => (a === 'lunch_out' ? LOOK.lunch : a === 'break_out' ? LOOK.break : LOOK.prayer);

  const overlay = (
    <>
      <Modal
        visible={open}
        transparent
        animationType="slide"
        onRequestClose={() => setOpen(false)}
        onDismiss={showConsent}>
        <Pressable style={styles.scrim} onPress={() => !busy && setOpen(false)} accessibilityLabel={t('close')} />
        <View style={[styles.sheet, {paddingBottom: 22 + insets.bottom}]} accessibilityViewIsModal>
          <View style={styles.handle} />
          {!look ? (
            <>
              <Text style={styles.sheetTitle}>{t('st.step.out')}</Text>
              <Text style={styles.sheetSub}>{t('st.step.out.sub')}</Text>
              {work ? (
                <Pressable
                  onPress={() => press(work)}
                  disabled={!!busy}
                  style={[styles.work, {backgroundColor: workLook.bg}, dirStyle()]}
                  accessibilityRole="button">
                  <View style={styles.workIcon}>
                    {busy === work ? (
                      <ActivityIndicator color={workLook.fg} />
                    ) : (
                      <Ionicons name={ICON[work]} size={26} color={workLook.fg} />
                    )}
                  </View>
                  <View style={styles.flex}>
                    <Text style={[styles.workTitle, {color: workLook.fg}]}>{actionText(work)}</Text>
                    <Text style={[styles.workSub, {color: workLook.fg}]} numberOfLines={2}>
                      {workSub}
                    </Text>
                  </View>
                </Pressable>
              ) : null}
              <View style={styles.tiles}>{breaks.map(a => tile(a, breakLook(a)))}</View>
              {autoRow}
            </>
          ) : (
            <>
              <View style={[styles.awayHead, dirStyle()]}>
                <View style={[styles.dot, {backgroundColor: look.dot, width: 10, height: 10}]} />
                <Text style={[styles.sheetTitle, {color: look.fg}]}>{stateName}</Text>
              </View>
              <Text style={styles.sheetSub}>{t('st.out.since', {time: since})}</Text>
              {back ? (
                <Pressable
                  onPress={() => press(back)}
                  disabled={!!busy}
                  style={[styles.backBtn, {backgroundColor: look.fg}]}
                  accessibilityRole="button">
                  {busy === back ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.backText}>{actionText(back)}</Text>
                  )}
                </Pressable>
              ) : null}
              {others.length ? (
                <>
                  <Text style={styles.note}>
                    {t(others.includes('lunch_out') ? 'sa.or.step.out' : 'st.from.market.note')}
                  </Text>
                  <View style={styles.tiles}>{others.map(a => tile(a, breakLook(a)))}</View>
                </>
              ) : (
                <Text style={styles.note}>{t('st.only.back')}</Text>
              )}
              {autoRow}
            </>
          )}
        </View>
      </Modal>
      {auto ? (
        <AutoStatusConsent
          visible={consentOpen}
          fixPermission={needsPermission}
          onClose={() => setConsentOpen(false)}
          onAccept={async () => {
            const next = await consent(true);
            setPerm(await backgroundPermission().catch(() => null));
            return next;
          }}
        />
      ) : null}
      {undoBar ? (
        <View style={[styles.undoBar, dirStyle(), {bottom: 22 + insets.bottom}]} accessibilityLiveRegion="polite">
          <Ionicons name={undoBar.located ? 'location' : 'location-outline'} size={16} color={undoBar.located ? '#47cd89' : '#c7d3e6'} />
          <Text style={styles.undoText} numberOfLines={2}>
            {undoBar.text} · {t(undoBar.located ? 'st.location.saved' : 'st.no.location')}
          </Text>
          <Pressable onPress={takeBack} hitSlop={8} accessibilityRole="button">
            <Text style={styles.undoBtn}>{t('st.undo')}</Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );

  return {pill, strip, overlay};
}

const styles = StyleSheet.create({
  flex: {flex: 1, minWidth: 0},
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    maxWidth: 210,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: 17,
    borderWidth: 1,
  },
  dot: {width: 9, height: 9, borderRadius: 5},
  pillText: {fontSize: 13.5, fontWeight: '700', flexShrink: 1},
  strip: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, paddingLeft: 16, paddingRight: 10},
  stripTitle: {fontSize: 14.5, fontWeight: '700'},
  stripSub: {fontSize: 12.5, opacity: 0.85},
  stripBtn: {minHeight: 40, minWidth: 96, paddingHorizontal: 16, borderRadius: 20, alignItems: 'center', justifyContent: 'center'},
  stripBtnText: {color: '#fff', fontWeight: '700', fontSize: 14},
  scrim: {flex: 1, backgroundColor: 'rgba(17,27,33,0.45)'},
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingTop: 10,
    paddingHorizontal: 16,
  },
  handle: {width: 40, height: 4, borderRadius: 2, backgroundColor: '#d0d5dd', alignSelf: 'center', marginBottom: 14},
  sheetTitle: {fontSize: 19, fontWeight: '800', color: BRAND.text},
  sheetSub: {fontSize: 13.5, color: BRAND.sub, marginTop: 4, marginBottom: 14},
  work: {flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, borderRadius: 16, marginBottom: 10},
  workIcon: {width: 48, height: 48, borderRadius: 14, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center'},
  workTitle: {fontSize: 17, fontWeight: '800'},
  workSub: {fontSize: 13, opacity: 0.85},
  tiles: {flexDirection: 'row', gap: 10},
  tile: {flex: 1, alignItems: 'center', gap: 8, paddingVertical: 14, paddingHorizontal: 4, borderRadius: 16, minHeight: 84, justifyContent: 'center'},
  tileText: {fontSize: 14, fontWeight: '700'},
  awayHead: {flexDirection: 'row', alignItems: 'center', gap: 8},
  backBtn: {height: 56, borderRadius: 16, alignItems: 'center', justifyContent: 'center'},
  backText: {color: '#fff', fontSize: 18, fontWeight: '800'},
  note: {fontSize: 12.5, color: BRAND.muted, textAlign: 'center', marginVertical: 12},
  undoBar: {
    position: 'absolute',
    left: 14,
    right: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingLeft: 14,
    paddingRight: 12,
    borderRadius: 14,
    backgroundColor: '#111b21',
    zIndex: 1000,
    elevation: 10,
  },
  undoText: {flex: 1, color: '#fff', fontSize: 13.5},
  card: {
    marginHorizontal: 12,
    marginTop: 8,
    padding: 12,
    borderRadius: 14,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: BRAND.line,
    gap: 6,
  },
  cardHead: {flexDirection: 'row', alignItems: 'center', gap: 6},
  cardTitle: {flex: 1, fontSize: 14.5, fontWeight: '800', color: BRAND.text},
  cardTag: {fontSize: 11.5, fontWeight: '700', color: BRAND.accent, backgroundColor: BRAND.accentSoft, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, overflow: 'hidden'},
  cardBody: {fontSize: 13.5, lineHeight: 19, color: BRAND.sub},
  cardBtns: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 4},
  cardBtn: {minHeight: 38, paddingHorizontal: 14, borderRadius: 19, alignItems: 'center', justifyContent: 'center'},
  cardBtnPrimary: {backgroundColor: BRAND.accent},
  cardBtnPlain: {backgroundColor: BRAND.accentSoft},
  cardBtnText: {fontSize: 13.5, fontWeight: '700'},
  autoRow: {flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12, padding: 12, borderRadius: 14, backgroundColor: BRAND.bg},
  autoIcon: {width: 36, height: 36, borderRadius: 10, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center'},
  autoTitle: {fontSize: 15, fontWeight: '700', color: BRAND.text},
  autoSub: {fontSize: 13, color: BRAND.sub},
  queue: {flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8, padding: 12, borderRadius: 14, backgroundColor: '#fef0c7'},
  queueTitle: {fontSize: 13.5, fontWeight: '700', color: '#93370d'},
  queueSub: {fontSize: 12.5, color: '#93370d', opacity: 0.9},
  undoBtn: {color: '#84adff', fontWeight: '800', fontSize: 13.5},
});

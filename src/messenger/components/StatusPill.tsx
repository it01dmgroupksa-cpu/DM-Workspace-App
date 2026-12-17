import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {BRAND} from '../config';
import {time} from '../format';
import {dirStyle, t, type StringKey} from '../i18n';
import {
  BACK,
  lookOf,
  LOOK,
  NoLocation,
  tapLocation,
  UNDO_MS,
  useStaffStatus,
  type StaffAction,
  type StaffState,
} from '../staffStatus';
import type {MessageLocation} from '../types';

// The staff status pill (design: claude.ai artifact D9nGH3WKZt1suo69KvZtVo). Eight buttons in one
// pill: every pair is "out, then in", so in the office the pill offers "Step out for…" and out of the
// office it offers only the way back. Usage in the chat list:
//   const st = useStatusPill(true);
//   header: {st.pill}   under the tabs: {st.strip}   last child of the screen: {st.overlay}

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

export function useStatusPill(enabled: boolean) {
  const {status, tap, undo} = useStaffStatus(enabled);
  const [open, setOpen] = useState(false);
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

  if (!enabled || !status) return {pill: null, strip: null, overlay: null};

  const state = status.state;
  const look = lookOf(state);
  const back = BACK[state];
  const since = status.since ? time(status.since) : '';
  // A state this app doesn't know yet (a newer panel) shows as "In office" rather than crashing.
  const stateName = t(STATE_KEY[state] ?? 'st.in.office');
  const pillText = look ? `${stateName} · ${since}` : stateName;
  const others = status.allowed.filter(a => a !== back);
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
      <Ionicons name="chevron-down" size={14} color={look ? look.fg : '#fff'} />
    </Pressable>
  );

  const strip =
    look && back ? (
      <View style={[styles.strip, {backgroundColor: look.bg}, dirStyle()]} accessibilityLiveRegion="polite">
        <View style={[styles.dot, {backgroundColor: look.dot, width: 10, height: 10}]} />
        <View style={styles.flex}>
          <Text style={[styles.stripTitle, {color: look.fg}]} numberOfLines={1}>
            {t('st.since', {state: stateName, time: since})}
          </Text>
          {status.workSince ? (
            <Text style={[styles.stripSub, {color: look.fg}]} numberOfLines={1}>
              {t('st.from.work', {state: t(state.startsWith('market_') ? 'st.market' : 'st.collection'), time: time(status.workSince)})}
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
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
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
                  <Text style={styles.note}>{t('st.from.market.note')}</Text>
                  <View style={styles.tiles}>{others.map(a => tile(a, breakLook(a)))}</View>
                </>
              ) : (
                <Text style={styles.note}>{t('st.only.back')}</Text>
              )}
            </>
          )}
        </View>
      </Modal>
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
  undoBtn: {color: '#84adff', fontWeight: '800', fontSize: 13.5},
});

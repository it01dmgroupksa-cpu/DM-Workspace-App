import React, {useEffect, useMemo, useState} from 'react';
import {Linking, Platform, StyleSheet, Text, type TextStyle} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {BRAND} from '../config';
import {dialNumber, whatsappNumber} from '../phones';
import {rich, runsRtl, type Run} from '../richtext';
import {markRuns, type MarkedRun} from '../search';
import {hitStyle} from './Highlight';
import {Sheet, type SheetItem} from './Sheet';
import {physicalAlign, t} from '../i18n';
import {emojify} from './Emoji';
import {scaled, useTextSize, type TextSize} from '../textSize';

// A message's text as WhatsApp shows it: *bold* and the other marks, links that open in
// the browser, phone numbers and emails that offer a call or an email, and @mentions.
// Arabic reads right to left, set by the message's first letter. A search (`match`) is marked
// in the text, keeping its bold, links and the rest.
export function RichText({
  text,
  names,
  meNames,
  onHold,
  match,
}: {
  text: string;
  // The mentioned names without the "@", and mine with it (they stand out).
  names: string[];
  meNames: string[];
  // Holding a link or number still opens the message's menu.
  onHold?: () => void;
  match?: string;
}) {
  const nameKey = names.join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const runs = useMemo(() => rich(text, names), [text, nameKey]);
  const shown = useMemo(() => (match ? markRuns(runs, match) : runs), [runs, match]);
  const [contact, setContact] = useState<Run | null>(null);
  const rtl = runsRtl(runs);
  // Settings › Text size (textSize.ts): small, normal or large.
  const size = useTextSize();
  const fontSize = scaled(15.5, size);
  const sized = size === 'normal' ? null : {fontSize, lineHeight: scaled(21, size)};
  // The invisible mark makes the first line read the message's way on both platforms,
  // even when it starts with a name or number in the other script. The text sits on the
  // message's own side (right for Arabic), in the Arabic layout too.
  const direction = physicalAlign(rtl ? 'right' : 'left') === 'right' ? styles.right : styles.left;
  return (
    <>
      <Text style={[styles.text, sized, direction]}>
        {rtl ? '‏' : '‎'}
        {shown.map((run: MarkedRun, i) => {
          const look = runStyle(run, meNames, size);
          // A link cut by a search match still opens as a whole.
          const whole = run.whole ?? run.text;
          if (run.kind === 'link' || run.kind === 'phone' || run.kind === 'email')
            return (
              <Text
                key={i}
                style={look}
                accessibilityRole="link"
                onLongPress={onHold}
                onPress={() =>
                  run.kind === 'link'
                    ? Linking.openURL(whole).catch(() => {})
                    : setContact({...run, text: whole})
                }>
                {emojify(run.text, fontSize)}
              </Text>
            );
          return look.length ? (
            <Text key={i} style={look}>
              {emojify(run.text, fontSize)}
            </Text>
          ) : (
            plainRun(run.text, i, fontSize)
          );
        })}
      </Text>
      {contact ? (
        <ContactSheet run={contact} onClose={() => setContact(null)} />
      ) : null}
    </>
  );
}

// Plain text stays a string; with emoji shown as pictures it becomes a keyed fragment.
function plainRun(text: string, key: number, size = 15.5) {
  const shown = emojify(text, size);
  return typeof shown === 'string' ? shown : <React.Fragment key={key}>{shown}</React.Fragment>;
}

function runStyle(run: MarkedRun, meNames: string[], size: TextSize = 'normal') {
  const look: TextStyle[] = [];
  const mono: TextStyle[] = size === 'normal' ? [styles.mono] : [styles.mono, {fontSize: scaled(14, size)}];
  if (run.kind === 'code') look.push(...mono, styles.code);
  if (run.kind === 'link' || run.kind === 'phone' || run.kind === 'email')
    look.push(styles.link);
  if (run.kind === 'mention') {
    look.push(styles.mention);
    if (meNames.includes(run.text)) look.push(styles.mentionMe);
  }
  if (run.bold) look.push(styles.bold);
  if (run.italic) look.push(styles.italic);
  if (run.mono) look.push(...mono);
  if (run.strike)
    look.push(
      look.includes(styles.link) ? styles.linkStrike : styles.strike,
    );
  if (run.hit) look.push(hitStyle);
  return look;
}

// Tapping a number: Call, WhatsApp (when it's on this phone) and Copy; an email: Send
// email and Copy. iPhone can only ask about WhatsApp once the app lists "whatsapp" in its
// LSApplicationQueriesSchemes (a native change), so there the option stays hidden.
function ContactSheet({run, onClose}: {run: Run; onClose: () => void}) {
  const phone = run.kind === 'phone';
  const wa = phone ? whatsappNumber(run.text) : null;
  const [hasWhatsApp, setHasWhatsApp] = useState(false);
  useEffect(() => {
    if (!wa) return;
    let live = true;
    Linking.canOpenURL(`whatsapp://send?phone=${wa}`)
      .then(ok => live && setHasWhatsApp(ok))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wa]);
  const items: SheetItem[] = phone
    ? [
        {
          label: t('call'),
          icon: 'call-outline',
          onPress: () =>
            Linking.openURL(`tel:${dialNumber(run.text)}`).catch(() => {}),
        },
        ...(hasWhatsApp && wa
          ? [
              {
                label: t('whatsapp.message'),
                icon: 'logo-whatsapp' as const,
                onPress: () =>
                  Linking.openURL(`whatsapp://send?phone=${wa}`).catch(() => {}),
              },
            ]
          : []),
        {
          label: t('copy.number'),
          icon: 'copy-outline',
          onPress: () => Clipboard.setStringAsync(dialNumber(run.text)),
        },
      ]
    : [
        {
          label: t('send.email'),
          icon: 'mail-outline',
          onPress: () => Linking.openURL(`mailto:${run.text}`).catch(() => {}),
        },
        {
          label: t('copy.email'),
          icon: 'copy-outline',
          onPress: () => Clipboard.setStringAsync(run.text),
        },
      ];
  return (
    <Sheet
      visible
      onClose={onClose}
      header={<Text style={styles.head}>{run.text}</Text>}
      items={items}
    />
  );
}

const MONO = Platform.select({ios: 'Menlo', default: 'monospace'});
const styles = StyleSheet.create({
  text: {fontSize: 15.5, color: BRAND.text, lineHeight: 21},
  left: {textAlign: 'left'},
  right: {textAlign: 'right'},
  link: {color: BRAND.read, textDecorationLine: 'underline'},
  linkStrike: {textDecorationLine: 'underline line-through'},
  mention: {color: BRAND.accent, fontWeight: '700'},
  mentionMe: {backgroundColor: 'rgba(245,158,11,0.22)'},
  bold: {fontWeight: '700'},
  italic: {fontStyle: 'italic'},
  strike: {textDecorationLine: 'line-through'},
  mono: {fontFamily: MONO, fontSize: 14},
  code: {backgroundColor: 'rgba(0,0,0,0.06)', color: BRAND.text},
  head: {
    fontSize: 15,
    fontWeight: '700',
    color: BRAND.text,
    textAlign: 'center',
    paddingHorizontal: 22,
    paddingTop: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: BRAND.line,
  },
});

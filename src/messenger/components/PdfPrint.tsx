import React, {useState} from 'react';
import {ActivityIndicator, Alert, Pressable} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {printLocalPdf} from '../downloads';
import {logError} from '../errorLog';

// Print in the header of a delivery or transfer card's PDF, as in the viewer of a PDF sent in a chat.
export function PdfPrint({path, name}: {path: string; name: string}) {
  const [busy, setBusy] = useState(false);
  async function print() {
    if (busy) return;
    setBusy(true);
    try {
      await printLocalPdf(path, `${name}.pdf`);
    } catch (e: any) {
      logError('pdf', e, {name, action: 'print'});
      Alert.alert('Print', e?.message || 'It did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Pressable onPress={print} disabled={busy} hitSlop={10} accessibilityRole="button" accessibilityLabel="Print">
      {busy ? <ActivityIndicator size="small" color={BRAND.accent} /> : <Ionicons name="print-outline" size={22} color={BRAND.text} />}
    </Pressable>
  );
}

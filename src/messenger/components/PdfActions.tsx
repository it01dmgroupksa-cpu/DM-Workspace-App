import React, {useState} from 'react';
import {ActivityIndicator, Alert, Pressable} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {canShareFiles, saveLocalPdf, shareLocal} from '../downloads';
import {logError} from '../errorLog';
import {shareErpPdf} from '../whatsapp';

// Share and Download in the header of a delivery or transfer card's PDF: the PDF already on the phone
// (loadErpPdfViewer). Printing is in iPhone's share sheet; on Android, Download then Open gives an app that prints.
export function PdfActions({path, name}: {path: string; name: string}) {
  const [busy, setBusy] = useState<'share' | 'save' | null>(null);
  async function run(kind: 'share' | 'save') {
    if (busy) return;
    setBusy(kind);
    const file = `${name}.pdf`;
    try {
      if (kind === 'save') await saveLocalPdf(path, file);
      else if (canShareFiles()) await shareLocal(path, 'application/pdf', file);
      // An Android build without the share sheet (before 1.4) sends to WhatsApp.
      else if (!(await shareErpPdf(path, file))) Alert.alert('Share', 'WhatsApp is not on this phone. Update the Durar app to share in other ways.');
    } catch (e: any) {
      logError('pdf', e, {name, action: kind});
      Alert.alert(kind === 'share' ? 'Share' : 'Download', e?.message || 'It did not work. Try again.');
    } finally {
      setBusy(null);
    }
  }
  const button = (kind: 'share' | 'save', label: string, icon: 'share-social-outline' | 'download-outline') => (
    <Pressable onPress={() => run(kind)} disabled={!!busy} hitSlop={10} accessibilityRole="button" accessibilityLabel={label}>
      {busy === kind ? <ActivityIndicator size="small" color={BRAND.accent} /> : <Ionicons name={icon} size={22} color={BRAND.text} />}
    </Pressable>
  );
  return (
    <>
      {button('share', 'Share', 'share-social-outline')}
      {button('save', 'Download', 'download-outline')}
    </>
  );
}

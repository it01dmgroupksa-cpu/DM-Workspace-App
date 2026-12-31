import React from 'react';
import {Alert, Pressable} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {logError} from '../errorLog';
import {shareErpPdf} from '../whatsapp';

// Share in the header of a delivery or transfer card's PDF: the PDF already on the phone (loadErpPdfViewer) in
// iPhone's share sheet, which also has Print and Save to Files.
export function PdfActions({path, name}: {path: string; name: string}) {
  const share = () =>
    shareErpPdf(path, `${name}.pdf`).then(
      shared => !shared && Alert.alert('Share', 'It did not work. Try again.'),
      (e: any) => {
        logError('pdf', e, {name, action: 'share'});
        Alert.alert('Share', e?.message || 'It did not work. Try again.');
      },
    );
  return (
    <Pressable onPress={share} hitSlop={10} accessibilityRole="button" accessibilityLabel="Share">
      <Ionicons name="share-outline" size={23} color={BRAND.text} />
    </Pressable>
  );
}

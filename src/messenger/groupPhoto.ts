import * as ImagePicker from 'expo-image-picker';

export type PickedPhoto = {uri: string; name: string; mime: string};

// A group picture from the gallery, cropped square by the system editor (as group info always
// did). Null when the person cancels.
export async function pickGroupPhoto(): Promise<PickedPhoto | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 0.7,
  });
  if (result.canceled) return null;
  const a = result.assets[0];
  return {
    uri: a.uri,
    name: a.fileName || `group-${Date.now()}.jpg`,
    mime: a.mimeType || 'image/jpeg',
  };
}

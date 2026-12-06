// @app-builder-platform-file - written by the platform; do not edit or rewrite.
// Saving an image (e.g. from react-native-view-shot's captureRef) to the
// phone's photo gallery. Write-only: the app may add to the gallery but never
// read it (reading needs Google Play's broad photo permission, which the
// platform does not declare - asking for it would fail on Android 13+).
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import { Platform } from 'react-native';

export type GallerySaveResult = 'saved' | 'denied' | 'unavailable' | 'failed';

export async function saveImageToGallery(uri: string): Promise<GallerySaveResult> {
  if (Platform.OS === 'web') return 'unavailable';
  try {
    const permission = await requestPermissionsAsync(true);
    if (!permission.granted) return 'denied';
    await Asset.create(uri);
    return 'saved';
  } catch {
    return 'failed';
  }
}

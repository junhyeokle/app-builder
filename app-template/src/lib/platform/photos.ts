// @app-builder-platform-file - written by the platform; do not edit or rewrite.
// Picking or taking a photo, and keeping it on this phone. Photos are never
// uploaded: they stay on the phone that took them.
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

export type PhotoResult =
  | { status: 'picked'; uri: string; width: number; height: number }
  | { status: 'canceled' }
  | { status: 'denied' }
  | { status: 'failed'; message: string };

/** Opens the gallery ('library') or the camera ('camera'). Works in the preview too (file chooser / browser camera). */
export async function pickPhoto(from: 'library' | 'camera' = 'library', options: { quality?: number } = {}): Promise<PhotoResult> {
  try {
    if (from === 'camera') {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) return { status: 'denied' };
    }
    const request: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: options.quality ?? 0.8 };
    const result = from === 'camera' ? await ImagePicker.launchCameraAsync(request) : await ImagePicker.launchImageLibraryAsync(request);
    if (result.canceled || !result.assets?.length) return { status: 'canceled' };
    const asset = result.assets[0];
    return { status: 'picked', uri: asset.uri, width: asset.width, height: asset.height };
  } catch (error) {
    return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Copies a picked photo into the app's own storage so it is still there after
 * a restart, and returns the uri to remember (e.g. in AsyncStorage). In the
 * preview (web) the picked uri is returned unchanged and lasts for the session.
 */
export function keepPhotoOnPhone(uri: string, name: string): string {
  if (Platform.OS === 'web') return uri;
  const safe = name.replace(/[^\w.-]/g, '_');
  const target = new File(Paths.document, safe);
  if (target.exists) target.delete();
  new File(uri).copy(target);
  return target.uri;
}

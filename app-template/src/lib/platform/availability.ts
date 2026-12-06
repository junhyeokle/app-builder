// @app-builder-platform-file - written by the platform; do not edit or rewrite.
// The preview is a web page; these phone features only work in the installed
// app. Check isAvailableHere(feature) before starting one and, when it is
// false, show NOT_HERE_MESSAGE (or similar inline text) instead.
import { Platform } from 'react-native';

export type PhoneFeature =
  | 'files' // expo-file-system, saving / sharing a file
  | 'gallery-save' // saving an image to the photo gallery
  | 'biometric' // fingerprint / face unlock
  | 'reminders' // scheduled local notifications
  | 'motion' // accelerometer, gyroscope, device motion, step counter
  | 'vibration'; // haptics

export const NOT_HERE_MESSAGE = '이 기능은 설치한 앱에서 동작해요';

export function isAvailableHere(_feature: PhoneFeature): boolean {
  return Platform.OS !== 'web';
}

/** True for the error the preview's stand-ins throw when a phone-only API is called. */
export function isUnavailableError(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === 'ERR_UNAVAILABLE_IN_PREVIEW';
}

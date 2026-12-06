// @app-builder-platform-file - web stand-in for expo-local-authentication (see common.js).
// No hardware, nothing enrolled; authenticateAsync resolves the API's own
// failure result { success: false, error: 'not_available' }.
const { resolveWith, stubModule } = require('./common');

module.exports = stubModule('expo-local-authentication', {
  hasHardwareAsync: resolveWith(false),
  isEnrolledAsync: resolveWith(false),
  supportedAuthenticationTypesAsync: resolveWith(() => []),
  getEnrolledLevelAsync: resolveWith(0),
  authenticateAsync: resolveWith(() => ({ success: false, error: 'not_available' })),
  cancelAuthenticate: resolveWith(undefined),
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3, BIOMETRIC: 2 },
});

// Hard-won environment constraints, shared by every prompt that generates or
// edits code in this project.
//
// Each of these is a real failure we hit, diagnosed, and fixed - but each fix
// landed in only ONE prompt, so the knowledge did not transfer. The audit
// found freeform.js carrying five of these, generate.js one, and modify.js
// none; then modify.js reproduced the ThemedText bug that generate.js had
// been immune to for a month, failing every ADD_FIELD request and rolling
// back. Build validation caught it every time, which is the safety net
// working - but the user could never land a modification.
//
// So: one place, imported by all three prompts. A lesson learned in any
// pipeline now protects all of them, including freeform-modify.js when it
// lands.
//
// The payment rule rides along for the same reason - it must reach every
// prompt that writes app code - although it is a product rule, not a build
// failure (lib/payment-policy.js). The device rule here is only the
// "no device connection" line: the full device rule goes only into prompts
// for projects that have a device feed (lib/device-feed.js).
const { PAYMENT_BUILD_RULE } = require('./payment-policy');
const { NO_DEVICE_FEED_RULE } = require('./device-feed');

// Phone features (sound, speech, location, camera, sensors, local reminders,
// ...). Every API below was type-checked against the packages installed in
// app-template (Expo SDK 57) and its web behaviour measured in scratch apps
// served with the preview's CSP (2026-12-06). The risky ones go through
// platform-owned helpers in src/lib/platform/ (app-template/src/lib/platform,
// installed by lib/scaffold.js syncPlatformSetup): one verified
// implementation beats prose the model may misread. On the web, packages
// that throw there get platform stand-ins (app-template/platform-stubs), a
// root error boundary (platform-entry.js) catches the rest, and
// lib/build-validate.js opens the export in a browser. The microphone and
// background modes are switched off in app-template/app.json, and build-apk.js
// keeps only the Android permissions of packages the app's bundle contains.
const PHONE_FEATURES_BUILD_RULE = `Phone features (these packages are installed; the API names below are the ones that exist in this project's versions - use them, not older APIs you may remember):
- The preview runs in a web browser, where some phone features do not exist. Before starting one of those, check isAvailableHere('files' | 'gallery-save' | 'biometric' | 'reminders' | 'motion' | 'vibration') from '@/lib/platform/availability' and, when it is false, show NOT_HERE_MESSAGE ("이 기능은 설치한 앱에서 동작해요", same module) as inline text instead. In the preview those packages answer "not available": permission requests resolve denied, availability checks false, other calls reject or throw an error for which isUnavailableError(error) is true - so wrap phone calls in try/catch, ask for a permission only when the user starts the feature, and show an inline message (never a crash, never Alert) when it is refused or unavailable. Call phone APIs from event handlers, effects (useEffect) and functions called from them - not at module scope and not in the component body while rendering; the hooks named use... below (useAudioPlayer, useCameraPermissions, useKeepAwake ...) are the exception and belong in the component body as usual.
- Files under src/lib/platform/ belong to the platform: import them, never write, copy or replace any file in that folder.
- Sound effects / background music / several sounds at once: there are NO audio files and none can be added, so sounds are generated: soundUri(spec) from '@/lib/platform/sound' returns a playable uri, built once and cached (works in the preview and on the phone). spec is { kind: 'tone', frequency, seconds, volume?, wave?: 'sine' | 'square' | 'triangle' } (beeps, alarms, a looping drone), { kind: 'melody', notes: [{ frequency, seconds }, ...] (frequency 0 = rest), volume?, wave? } (jingles, short tunes) or { kind: 'noise', seconds, volume?, color?: 'white' | 'soft' } ('soft' sounds like rain or wind). Clips are at most 5 seconds; loop for longer. Play with expo-audio: const player = useAudioPlayer({ uri: soundUri(spec) }) in a component, or createAudioPlayer({ uri: soundUri(spec) }) in a handler (call player.remove() when done with it); player.play(), player.pause(), player.seekTo(seconds), player.volume = 0.5, player.loop = true; several players can play at the same time. useAudioPlayerStatus(player) gives { playing, currentTime, duration, isLoaded }. Call setAudioModeAsync({ playsInSilentMode: true }) once in an effect. Sound stops when the app goes to the background - unless the app declares "background-audio" in the manifest "needs" (music, sleep sounds): then call setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true }).
- Recording sound (expo-audio, only when the app declares "microphone" in the manifest "needs"): const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY); before recording: const { granted } = await requestRecordingPermissionsAsync() (show an inline message when refused), await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true }); await recorder.prepareToRecordAsync(); recorder.record(); stop with await recorder.stop() and use recorder.uri (keep it on the phone, like photos; play it back with useAudioPlayer({ uri })). useAudioRecorderState(recorder) gives { isRecording, durationMillis }.
- Reading text aloud (expo-speech): Speech.speak(text, { language: 'ko-KR', rate: 1, pitch: 1, onDone, onError }); Speech.stop(); await Speech.isSpeakingAsync(). Text longer than Speech.maxSpeechInputLength fails: split long text into sentences and speak them one after another (start the next in onDone). (Speech.pause/resume do not work on Android - do not use them.) Works in the preview with the browser's voice.
- Vibration feedback (expo-haptics): Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light | Medium | Heavy), Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success | Warning | Error), Haptics.selectionAsync(). Silently does nothing in the preview.
- Current location while the app is open (expo-location): const { status } = await Location.requestForegroundPermissionsAsync(); when status === 'granted': const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }) -> pos.coords.latitude / longitude; live: const sub = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: 2000, distanceInterval: 5 }, (pos) => ...), and sub.remove() on unmount. Compute distances yourself (haversine). Only while the app is open - never in the background. In the preview the browser asks for permission and may refuse: show the refused message.
- Maps: there is NO map view. Show places as a list with distance, and open the phone's map app with Linking.openURL(\`https://www.google.com/maps/search/?api=1&query=\${lat},\${lng}\`) (expo-linking).
- Tilt / motion / steps (expo-sensors, installed app only - isAvailableHere('motion')): Accelerometer, Gyroscope, DeviceMotion: X.setUpdateInterval(ms); const sub = X.addListener((data) => ...); sub.remove() on unmount. Steps: await Pedometer.requestPermissionsAsync(), then Pedometer.watchStepCount((r) => r.steps) counts steps since the screen started listening (no step history on Android). In the preview nothing is reported, so a tilt game should offer on-screen buttons there.
- Camera and barcode/QR scanning (expo-camera): const [permission, requestPermission] = useCameraPermissions(); render <CameraView ref={cameraRef} style={{ flex: 1 }} facing="back" onCameraReady={() => setReady(true)} barcodeScannerSettings={{ barcodeTypes: ['qr', 'ean13'] }} onBarcodeScanned={scanned ? undefined : (r) => ...r.data} /> only when permission?.granted; photo (only after onCameraReady): const pic = await cameraRef.current?.takePictureAsync({ quality: 0.7 }) -> pic.uri; type the ref useRef<CameraView | null>(null). In the preview the browser asks for camera permission and the computer may have no camera: handle it with a message.
- Picking or taking a photo: const r = await pickPhoto('library' | 'camera') from '@/lib/platform/photos' -> { status: 'picked', uri, width, height } | { status: 'canceled' } | { status: 'denied' } | { status: 'failed', message }. Show it with expo-image <Image source={{ uri }} />. Photos stay on this phone only - never upload them, never store them in the database. To keep one after a restart: const kept = keepPhotoOnPhone(uri, name) (same module; returns the uri to remember locally, e.g. in AsyncStorage - in the preview it returns the picked uri for the session); call it in the handler after the pick, inside try/catch. Picking works in the preview too.
- Saving a screen as an image: const uri = await captureRef(viewRef, { format: 'png', quality: 1, result: 'tmpfile' }) (react-native-view-shot) on a <View ref={viewRef} collapsable={false}>; then await saveImageToGallery(uri) from '@/lib/platform/gallery' -> 'saved' | 'denied' | 'unavailable' | 'failed' (it asks only for permission to ADD photos; reading the gallery is not available). Or share it: if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: 'image/png' }). Installed app only (isAvailableHere('gallery-save')). Never use expo-media-library directly.
- Fingerprint / face unlock (expo-local-authentication, installed app only - isAvailableHere('biometric')): if (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync()): const r = await LocalAuthentication.authenticateAsync({ promptMessage: '잠금 해제' }); r.success. It only confirms the phone's owner is holding it - it is not an account login.
- Reminders the phone schedules for itself (LOCAL notifications only): const r = await scheduleReminder({ title, body }, when) from '@/lib/platform/reminders', where when is { daily: { hour, minute } } | { weekly: { weekday (1 = Sunday ... 7 = Saturday), hour, minute } } | { at: Date } | { afterSeconds, repeats? } (repeating: at least 60 seconds) -> { status: 'scheduled', id } | { status: 'denied' } | { status: 'unavailable' } (the preview) | { status: 'failed', message }. Keep the id (e.g. in AsyncStorage) to cancelReminder(id); also cancelAllReminders() and scheduledReminderIds(). The helper sets up the Android channel, the permission request and showing reminders while the app is open - do not call expo-notifications yourself. A reminder may arrive later than the set time on Android - never promise to-the-minute timing in the UI, unless the app is an alarm or calendar app that declares "exact-alarm" in the manifest "needs". Nothing can be sent from a server or by another user.
- Saving / sharing a file (expo-file-system + expo-sharing, installed app only - isAvailableHere('files')): const f = new File(Paths.document, 'export.csv'); if (f.exists) f.delete(); f.create(); f.write(text); then if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(f.uri, { mimeType: 'text/csv' }). Read with await f.text(). The old FileSystem.documentDirectory / writeAsStringAsync API does not exist or throws here - the build rejects it.
- Charts and drawings (react-native-svg): import Svg, { Rect, Line, Polyline, Circle, Path, Text as SvgText } from 'react-native-svg' and draw bars/lines/pies from the data yourself - no chart library is installed. Works in the preview.
- Keeping the screen on (expo-keep-awake): call useKeepAwake() in the screen that must stay on (a workout timer, a recipe step).
- Clipboard (expo-clipboard): await Clipboard.setStringAsync(text) to copy. Reading the clipboard (getStringAsync) is refused in the preview - offer pasting only as a convenience with a fallback text field.
- Screen orientation: every app is portrait-only unless the manifest "needs" lists "rotate" (turns with the phone) or "landscape" (always landscape).
- NOT available, do not attempt: speech recognition, video recording with sound, location or other work while the app is in the background or closed (background tasks), an in-app map, remote push, uploading files or photos to a server, reading the photo gallery (other than picking a photo), home-screen widgets, Bluetooth / NFC, contacts, calendar.`;

// Supabase Auth on the per-user path (project B's auth requires e-mail
// confirmation). Only for apps that sign up through Supabase Auth themselves:
// an app on the platform's data service (lib/shared-data) has its own account
// rules for its login method, and an app without login has none.
const SUPABASE_EMAIL_SIGNUP_RULE = `- If the app has sign-up: the shared Supabase project requires e-mail confirmation, so supabase.auth.signUp() usually returns NO session. After a successful signUp with no session, tell the user (inline UI) that a confirmation e-mail was sent and they must open the link in it before logging in. Never say sign-up is complete, never say they can log in now, and never navigate as if they were signed in. Only treat them as signed in when signUp actually returned a session.`;

// Apply to ANY generated React Native / Expo code here, template or freeform.
// supabaseSignUp: false leaves SUPABASE_EMAIL_SIGNUP_RULE out (freeform.js, by the app's login method).
const envConstraints = ({ supabaseSignUp = true } = {}) => `Environment constraints (each of these has actually broken a build here - they are not hypothetical):
- NEVER type a setInterval/setTimeout handle as "NodeJS.Timeout" - it does not resolve in this React Native/Expo TypeScript setup. Use "ReturnType<typeof setInterval>" / "ReturnType<typeof setTimeout>".
- NEVER use React Native's Alert.alert() for errors, confirmations or any user-facing message. The preview runs on Expo Web (react-native-web), where Alert.alert silently does nothing - the app just looks frozen. Show messages as inline UI (e.g. a <Text> with an error style).
- "StyleSheet.absoluteFillObject" does not exist on this project's StyleSheet type. Use "StyleSheet.absoluteFill".
- NEVER call "useRef<T>()" with no argument when T does not include undefined - TypeScript requires an initial value here. Use "useRef<T | null>(null)" or pass a real initial value.
- When applying a style conditionally inside a style array, make sure the condition is a real boolean, never a number that can be 0: use "count > 0 && {...}" or "!!count && {...}", never "count && {...}". A falsy 0 leaks into the array and fails the style type.
- Only import packages already installed in this project. Do not add dependencies.
- Files under src/ui/ are the platform's UI kit (imported from '@/ui'): import them, never write, copy or replace any file in that folder, and never create src/ui.tsx.
${supabaseSignUp ? `${SUPABASE_EMAIL_SIGNUP_RULE}\n` : ''}

${PHONE_FEATURES_BUILD_RULE}

${PAYMENT_BUILD_RULE}
${NO_DEVICE_FEED_RULE}`;
const ENV_CONSTRAINTS = envConstraints();

// Applies ONLY to the template pipeline (generate.js / modify.js). Freeform
// projects do not have ThemedText - freeform.js excludes src/ from the
// scaffold; their parts come from the platform UI kit (app-template/src/ui,
// copied by lib/scaffold.js syncPlatformSetup, described by lib/ui-kit.js).
const TEMPLATE_CONSTRAINTS = `- CRITICAL: the ONLY valid values for ThemedText's "type" prop are exactly: default, title, small, smallBold, subtitle, link, linkPrimary, code. This is NOT the stock Expo template's ThemedText (which has other names like "defaultSemiBold") - it is a custom component local to this project, and any other value fails TypeScript compilation. When unsure, omit the "type" prop entirely rather than guessing.`;

module.exports = { ENV_CONSTRAINTS, envConstraints, SUPABASE_EMAIL_SIGNUP_RULE, TEMPLATE_CONSTRAINTS, PHONE_FEATURES_BUILD_RULE };

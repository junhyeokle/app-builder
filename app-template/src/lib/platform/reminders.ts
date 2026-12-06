// @app-builder-platform-file - written by the platform; do not edit or rewrite.
// Reminders this phone schedules for itself (local notifications). They
// arrive even when the app is closed, but on Android possibly some minutes
// after the set time (exact alarms are not enabled). Nothing can be sent
// from a server or by another user. In the preview every call returns
// 'unavailable'.
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export type ReminderWhen =
  | { daily: { hour: number; minute: number } }
  | { weekly: { weekday: number; hour: number; minute: number } } // weekday 1 = Sunday ... 7 = Saturday
  | { at: Date }
  | { afterSeconds: number; repeats?: boolean }; // repeating: at least 60 seconds

export type ReminderResult = { status: 'scheduled'; id: string } | { status: 'denied' } | { status: 'unavailable' } | { status: 'failed'; message: string };

// Android channel every reminder uses (shown to the user as '알림' in the
// phone's notification settings).
const CHANNEL_ID = 'reminders';

// Reminders that fire while the app is open are shown too. Set when this
// file loads - and the platform entry loads it at app start whenever the app
// uses it - not only when something is scheduled: without a handler a
// reminder arriving while the app is open is not shown at all.
if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
}

let ready: Promise<boolean> | null = null;

function setUp(): Promise<boolean> {
  if (!ready) {
    ready = (async () => {
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync(CHANNEL_ID, { name: '알림', importance: Notifications.AndroidImportance.DEFAULT });
      }
      const { granted } = await Notifications.requestPermissionsAsync();
      return granted;
    })();
    // Ask again next time after a refusal or a failure (a rejected setup
    // must not stay cached for the rest of the session).
    ready.then(
      (granted) => {
        if (!granted) ready = null;
      },
      () => {
        ready = null;
      }
    );
  }
  return ready;
}

function trigger(when: ReminderWhen): Notifications.NotificationTriggerInput {
  const T = Notifications.SchedulableTriggerInputTypes;
  const channelId = CHANNEL_ID;
  if ('daily' in when) return { type: T.DAILY, hour: when.daily.hour, minute: when.daily.minute, channelId };
  if ('weekly' in when) return { type: T.WEEKLY, weekday: when.weekly.weekday, hour: when.weekly.hour, minute: when.weekly.minute, channelId };
  if ('at' in when) return { type: T.DATE, date: when.at, channelId };
  return { type: T.TIME_INTERVAL, seconds: Math.max(when.repeats ? 60 : 1, Math.round(when.afterSeconds)), repeats: !!when.repeats, channelId };
}

/** Schedules a reminder; keep the returned id to cancel it later. */
export async function scheduleReminder(content: { title: string; body?: string }, when: ReminderWhen): Promise<ReminderResult> {
  if (Platform.OS === 'web') return { status: 'unavailable' };
  try {
    if (!(await setUp())) return { status: 'denied' };
    const id = await Notifications.scheduleNotificationAsync({ content: { title: content.title, body: content.body ?? '' }, trigger: trigger(when) });
    return { status: 'scheduled', id };
  } catch (error) {
    return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
}

export async function cancelReminder(id: string): Promise<void> {
  if (Platform.OS === 'web') return;
  await Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
}

export async function cancelAllReminders(): Promise<void> {
  if (Platform.OS === 'web') return;
  await Notifications.cancelAllScheduledNotificationsAsync().catch(() => {});
}

/** The ids of the reminders still scheduled on this phone ([] in the preview). */
export async function scheduledReminderIds(): Promise<string[]> {
  if (Platform.OS === 'web') return [];
  const all = await Notifications.getAllScheduledNotificationsAsync().catch(() => []);
  return all.map((n) => n.identifier);
}

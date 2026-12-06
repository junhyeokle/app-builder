// @app-builder-platform-file - written by the platform and copied into every
// app that shows values from a physical device. Do not edit or rewrite it:
// the generator restores it after every model change.
//
// What it does:
//   - signs the app user in: in an app WITHOUT accounts anonymously on demand,
//     so it needs no login screen; in an app WITH accounts
//     (DEVICE_SIGN_IN = 'accounts' in src/lib/device-config.ts, written by
//     the platform and bundled like any source file) never
//     anonymously - it waits for the app's own login (phase 'needs_login').
//     Once this phone has seen a real account session it never signs in
//     anonymously either, so a logout or a failed refresh cannot be replaced
//     by an anonymous session that passes the app's login gate;
//   - claimDevice(code): registers this user as a viewer of the device the
//     connection code belongs to (server RPC app_builder_device_claim), and
//     remembers the device id on the phone;
//   - useDeviceState<T>(): the device's latest value, live. One initial read
//     plus a Realtime subscription to that device's row, re-subscribed after a
//     dropped connection, whenever the app returns to the foreground and when
//     the signed-in user changes. Access is decided explicitly: when no value
//     is visible the hook reads this user's own viewer row, and without one
//     (the owner disconnected all phones, the device was removed, or the
//     session belongs to another user now) it forgets the device and asks for
//     a code again (error 'disconnected').
//
// Only the LATEST value lives on the server. History and statistics belong on
// the phone (AsyncStorage), kept by the app's own screens. The app never
// reads app_builder_devices (no privilege): the device id comes from the
// claim result, the value and its server time from app_builder_device_state.
//
// Staleness and clocks: the server stamps updated_at; the phone's clock may be
// off by seconds or minutes. A value that arrives over Realtime is aged from
// the moment the phone RECEIVED it (no clock comparison at all). A value read
// at start-up is aged against the server clock, using the phone-server offset
// measured from recent Realtime deliveries when one is known; until then the
// phone clock is assumed correct, and a negative age (phone behind) counts as 0.
// A value never replaces one with a later server time (a slow initial read
// cannot undo a newer Realtime delivery).
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { DEVICE_PROJECT_ID, DEVICE_SIGN_IN } from '@/lib/device-config';
import { supabase } from '@/lib/supabase';

export type DevicePhase =
  | 'signing_in' // getting a session
  | 'needs_login' // the app has accounts and nobody is logged in: show the app's login
  | 'needs_code' // no device connected on this phone (or it was disconnected: error 'disconnected') - show the code input
  | 'connecting' // subscribing / reading the first value
  | 'live' // a value newer than the staleness threshold
  | 'stale' // connected, but the device has not sent anything for a while
  | 'offline' // the phone lost its connection to the server; retrying
  | 'no_data' // connected, the device has not sent a value yet
  | 'error'; // sign-in failed; see `error`, call retry()

export type DeviceError =
  | 'anonymous_sign_in_failed' // could not get a session (usually no internet)
  | 'needs_login' // the app has accounts: log in first
  | 'malformed_code' // not 13 code characters - checked on the phone, costs no attempt
  | 'rejected' // server: wrong or expired code (it does not say which)
  | 'not_signed_in' // server: the request arrived without a valid session
  | 'rate_limited' // server: too many wrong attempts; wait about 10 minutes
  | 'device_full' // server: the device already has 20 connected phones
  | 'disconnected' // this phone's access was removed (the owner disconnected all phones, or the device was removed)
  | 'network'
  | 'unknown';

/** Plain-Korean message for each error, ready to show under the code input. */
export const DEVICE_ERROR_MESSAGES_KO: Record<DeviceError, string> = {
  anonymous_sign_in_failed: '앱을 준비하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.',
  needs_login: '먼저 로그인해 주세요. 로그인한 계정으로 기기를 연결할 수 있어요.',
  malformed_code: '연결 코드는 숫자와 영문 대문자 13자리예요(예: ABCD-EFGHJ-KLMN). 다시 확인해 주세요.',
  rejected: '연결 코드가 맞지 않거나 기한이 지났어요. 코드를 다시 확인하거나 새 코드를 받아 입력해 주세요.',
  not_signed_in: '앱의 로그인 상태가 끊겼어요. 다시 시도해 주세요. 계속되면 앱을 껐다 켜 주세요.',
  rate_limited: '틀린 코드를 너무 많이 입력했어요. 10분쯤 뒤에 다시 시도해 주세요.',
  device_full: '이 기기에 연결할 수 있는 폰 수(20대)가 가득 찼어요. 기기 주인에게 연결을 정리해 달라고 해 주세요.',
  disconnected: '기기와의 연결이 해제됐어요. 새 연결 코드를 받아 입력해 주세요.',
  network: '인터넷 연결이 불안정해요. 잠시 후 다시 시도해 주세요.',
  unknown: '연결하지 못했어요. 잠시 후 다시 시도해 주세요.',
};

/** The message for an error code, in Korean. */
export function deviceErrorMessage(error: DeviceError): string {
  return DEVICE_ERROR_MESSAGES_KO[error];
}

export type DeviceState<T> = {
  phase: DevicePhase;
  payload: T | null;
  /** Server time of the value (ISO string), or null. */
  updatedAt: string | null;
  /** How old the value is in ms, corrected for the phone's clock; null without a value. */
  ageMs: number | null;
  error: DeviceError | null;
  /** Re-run sign-in and the subscription now. */
  retry: () => void;
};

export type ClaimResult = { ok: true; deviceId: string } | { ok: false; error: DeviceError };

export type SignInResult = 'ok' | 'needs_login' | 'failed';

const SLUG = process.env.EXPO_PUBLIC_PROJECT_SLUG || 'app';
const SIGN_IN_MODE: 'accounts' | 'anonymous' = DEVICE_SIGN_IN === 'accounts' ? 'accounts' : 'anonymous';
const DEVICE_ID_KEY = `app-builder-device-id-${SLUG}`;
// Per project, not just per slug: a later project reusing the slug in the
// same browser (preview storage) must not inherit the flag.
const ACCOUNT_SEEN_KEY = `app-builder-account-seen-${SLUG}-${DEVICE_PROJECT_ID}`;
const STATE_TABLE = 'app_builder_device_state';
const VIEWERS_TABLE = 'app_builder_device_viewers';
const FORGET_TIMEOUT_MS = 5000;

const CODE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{13}$/;

/**
 * Same rule as the server's claim function (ASCII whitespace and hyphens
 * removed, a-z uppercased), after folding full-width characters from a phone
 * keyboard to ASCII (NFKC: "ＡＢ－" -> "AB-"). Only a result of 13 code
 * characters is sent, so the server's own normalisation never changes it.
 */
export function normaliseCode(code: string): string {
  return code
    .normalize('NFKC')
    .replace(/[ \t\n\v\f\r-]/g, '')
    .replace(/[a-z]/g, (c) => c.toUpperCase());
}

/** A code grouped for reading and typing: "ABCD-EFGHJ-KLMN" (4-5-4). */
export function formatCode(code: string): string {
  const c = normaliseCode(code);
  return [c.slice(0, 4), c.slice(4, 9), c.slice(9)].filter(Boolean).join('-');
}

// --- session -----------------------------------------------------------------

let signingIn: Promise<SignInResult> | null = null;
// The user of the last successful ensureSignedIn(), or null.
let currentUserId: string | null = null;

async function readFlag(key: string): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(key)) === '1';
  } catch {
    return false;
  }
}

async function setFlag(key: string): Promise<void> {
  try {
    await AsyncStorage.setItem(key, '1');
  } catch {
    // best effort: SIGN_IN_MODE still applies
  }
}

/**
 * A usable session: an account session, or - only in an app without accounts
 * that has never had one on this phone - an anonymous one (created if
 * needed). 'needs_login' otherwise. Concurrent callers share one attempt.
 */
export function ensureSignedIn(): Promise<SignInResult> {
  if (!signingIn) {
    signingIn = (async (): Promise<SignInResult> => {
      const { data } = await supabase.auth.getSession();
      const session = data.session;
      if (session && !session.user.is_anonymous) {
        await setFlag(ACCOUNT_SEEN_KEY);
        currentUserId = session.user.id;
        return 'ok';
      }
      if (SIGN_IN_MODE === 'accounts' || (await readFlag(ACCOUNT_SEEN_KEY))) {
        currentUserId = null;
        return 'needs_login';
      }
      if (session) {
        currentUserId = session.user.id;
        return 'ok';
      }
      const { data: anon, error } = await supabase.auth.signInAnonymously();
      currentUserId = !error && anon.session ? anon.session.user.id : null;
      return currentUserId ? 'ok' : 'failed';
    })()
      .catch((): SignInResult => {
        currentUserId = null;
        return 'failed';
      })
      .finally(() => {
        signingIn = null;
      });
  }
  return signingIn;
}

// --- the device id on this phone ----------------------------------------------

const deviceListeners = new Set<(id: string | null) => void>();
// Why the device was forgotten, shown with needs_code until the next claim.
let disconnectNotice: DeviceError | null = null;

async function readDeviceId(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(DEVICE_ID_KEY);
  } catch {
    return null;
  }
}

async function writeDeviceId(id: string | null): Promise<void> {
  try {
    if (id) await AsyncStorage.setItem(DEVICE_ID_KEY, id);
    else await AsyncStorage.removeItem(DEVICE_ID_KEY);
  } finally {
    for (const listener of deviceListeners) listener(id);
  }
}

/** The device connected on this phone, or null. */
export function getConnectedDeviceId(): Promise<string | null> {
  return readDeviceId();
}

/**
 * Forget the device on this phone (the code has to be entered again). When
 * signed in, the server link is released too (app_builder_device_forget), so
 * the phone stops counting against the device's 20 viewers; a failure there
 * never blocks forgetting on the phone.
 */
export async function forgetDevice(): Promise<void> {
  disconnectNotice = null;
  const id = await readDeviceId();
  if (id) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session) {
        // Bounded: on a dead network the button must not wait for the fetch
        // to fail (can be a minute on React Native). The request is aborted.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FORGET_TIMEOUT_MS);
        try {
          await supabase.rpc('app_builder_device_forget', { p_device_id: id }).abortSignal(controller.signal);
        } finally {
          clearTimeout(timer);
        }
      }
    } catch {
      // offline or not allowed: the phone forgets anyway
    }
  }
  try {
    await writeDeviceId(null);
  } catch {
    // storage failed; the hooks were told anyway
  }
}

/** Connect this phone to the device a connection code belongs to. */
export async function claimDevice(code: string): Promise<ClaimResult> {
  const normalised = normaliseCode(code);
  // The server counts a malformed code as a failed attempt (5 per 10 minutes).
  if (!CODE_PATTERN.test(normalised)) return { ok: false, error: 'malformed_code' };
  const signIn = await ensureSignedIn();
  if (signIn === 'needs_login') return { ok: false, error: 'needs_login' };
  if (signIn === 'failed') return { ok: false, error: 'anonymous_sign_in_failed' };
  const { data, error } = await supabase.rpc('app_builder_device_claim', { p_code: normalised });
  // A database error (e.g. a lock timeout) carries a code; a failed request does not.
  if (error) return { ok: false, error: error.code ? 'unknown' : 'network' };
  const result = (data ?? {}) as { ok?: boolean; device_id?: string; error?: string };
  if (result.ok && typeof result.device_id === 'string') {
    disconnectNotice = null;
    try {
      await writeDeviceId(result.device_id);
    } catch {
      return { ok: false, error: 'unknown' };
    }
    return { ok: true, deviceId: result.device_id };
  }
  // The claim function's only errors (migration 2026-12-04_device_link.sql).
  switch (result.error) {
    case 'rejected': // wrong, expired or revoked - deliberately indistinguishable
    case 'not_signed_in':
    case 'rate_limited':
    case 'device_full':
      return { ok: false, error: result.error };
    default:
      return { ok: false, error: 'unknown' };
  }
}

// --- the live value -----------------------------------------------------------

type Row = { device_id: string; payload: unknown; updated_at: string };

// Phone clock minus server clock (plus delivery latency): the smallest of the
// last OFFSET_WINDOW Realtime deliveries, shared by all hooks. A rolling window,
// so a phone clock corrected later (NTP) is followed. null until a delivery.
const OFFSET_WINDOW = 20;
const recentOffsets: number[] = [];
let clockOffsetMs: number | null = null;

function recordOffset(offset: number) {
  recentOffsets.push(offset);
  if (recentOffsets.length > OFFSET_WINDOW) recentOffsets.shift();
  clockOffsetMs = Math.min(...recentOffsets);
}

// Realtime starts streaming postgres_changes some seconds AFTER the channel
// reports SUBSCRIBED (measured on the apps project, 2026-12-06: a value pushed
// right after SUBSCRIBED was not delivered; later ones arrived in 220-660 ms).
// A change in that window would be missed until the device's next push, so
// the latest value is read again shortly after subscribing, when the server
// says the replication stream is ready, and every SAFETY_READ_MS while the
// app is in the foreground (a silently dead stream must not show an old value
// as live). Every read goes through the server-time ordering: nothing goes back.
const CATCH_UP_READS_MS = [2000, 6000];
const SAFETY_READ_MS = 30000;
const RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 20000, 30000];

type Internal<T> = {
  phase: DevicePhase;
  payload: T | null;
  updatedAt: string | null;
  // Phone time the value counts from (receipt time, or server time corrected).
  valueSinceLocalMs: number | null;
  error: DeviceError | null;
};

const INITIAL: Internal<never> = { phase: 'signing_in', payload: null, updatedAt: null, valueSinceLocalMs: null, error: null };
const NO_VALUE = { payload: null, updatedAt: null, valueSinceLocalMs: null };

/**
 * The device's latest value. `staleAfterMs` (default 15 s): a value older than
 * this makes the phase "stale".
 */
export function useDeviceState<T = Record<string, unknown>>({ staleAfterMs = 15000 }: { staleAfterMs?: number } = {}): DeviceState<T> {
  const [state, setState] = useState<Internal<T>>(INITIAL);
  const [deviceId, setDeviceId] = useState<string | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const recheck = useRef<(() => void) | null>(null);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // Which device: stored id, kept in sync with claimDevice / forgetDevice.
  useEffect(() => {
    let active = true;
    const listener = (id: string | null) => {
      if (!active) return;
      setDeviceId(id);
      // Re-claiming the same device (after a disconnect) must restart too.
      setAttempt((n) => n + 1);
    };
    deviceListeners.add(listener);
    readDeviceId().then((id) => {
      if (active) setDeviceId((current) => (current === undefined ? id : current));
    });
    return () => {
      active = false;
      deviceListeners.delete(listener);
    };
  }, []);

  // Sign-in, initial read and subscription for one device. Everything it
  // starts is stopped in its cleanup; a changed device, retry() or unmount
  // runs that cleanup before anything new starts. Each connect() gets a
  // generation number; a connect() that was overtaken stops at its next step,
  // so overlapping calls never leave a second channel behind.
  useEffect(() => {
    if (deviceId === undefined) return;
    let cancelled = false;
    let channel: RealtimeChannel | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    // Re-reads of the current subscription (catch-up timers, safety interval).
    let readTimers: ReturnType<typeof setTimeout>[] = [];
    let safetyTimer: ReturnType<typeof setInterval> | null = null;
    let failures = 0;
    let generation = 0;
    // Newest server time accepted (ms) and its text, for ordering and dedupe.
    let lastServerMs: number | null = null;
    let lastUpdatedAt: string | null = null;
    // The user the current subscription was made for: undefined while
    // connecting, null when nobody is signed in.
    let connectedUser: string | null | undefined;

    const current = (gen: number) => !cancelled && gen === generation;

    const update = (patch: Partial<Internal<T>>) => {
      if (!cancelled) setState((s) => ({ ...s, ...patch }));
    };

    const forgetValue = () => {
      lastServerMs = null;
      lastUpdatedAt = null;
    };

    const accept = (row: Row, viaRealtime: boolean) => {
      const serverMs = Date.parse(row.updated_at);
      if (row.updated_at === lastUpdatedAt) return;
      if (Number.isFinite(serverMs) && lastServerMs !== null && serverMs <= lastServerMs) return;
      if (Number.isFinite(serverMs)) lastServerMs = serverMs;
      lastUpdatedAt = row.updated_at;
      const receivedMs = Date.now();
      let since = receivedMs;
      if (viaRealtime) {
        if (Number.isFinite(serverMs)) recordOffset(receivedMs - serverMs);
      } else if (Number.isFinite(serverMs)) {
        since = Math.min(receivedMs, serverMs + (clockOffsetMs ?? 0));
      }
      if (!cancelled) setNow(receivedMs);
      update({ payload: row.payload as T, updatedAt: row.updated_at, valueSinceLocalMs: since, phase: 'live', error: null });
    };

    const teardown = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      for (const t of readTimers) clearTimeout(t);
      readTimers = [];
      if (safetyTimer) clearInterval(safetyTimer);
      safetyTimer = null;
      recheck.current = null;
      if (channel) {
        const old = channel;
        channel = null;
        supabase.removeChannel(old).catch(() => {});
      }
    };

    const scheduleReconnect = () => {
      if (cancelled || retryTimer) return;
      const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)];
      failures += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };

    const goOffline = (gen: number) => {
      if (!current(gen)) return;
      update({ phase: 'offline' });
      teardown();
      scheduleReconnect();
    };

    // The latest visible value; without one, whether this user may still see
    // the device at all (its own viewer row is readable). A background
    // re-read (quiet) that fails leaves a working channel alone: the channel
    // status reports a real outage.
    const readLatest = async (id: string, gen: number, quiet = false) => {
      const { data, error } = await supabase.from(STATE_TABLE).select('device_id, payload, updated_at').eq('device_id', id).maybeSingle();
      if (!current(gen)) return;
      if (error) return quiet ? undefined : goOffline(gen);
      if (data) {
        accept(data as Row, false);
        return;
      }
      const viewer = await supabase.from(VIEWERS_TABLE).select('device_id').eq('device_id', id).maybeSingle();
      if (!current(gen)) return;
      if (viewer.error) return quiet ? undefined : goOffline(gen);
      if (!viewer.data) {
        // Access removed: forget the device; every hook returns to needs_code.
        generation += 1;
        teardown();
        forgetValue();
        disconnectNotice = 'disconnected';
        update({ phase: 'needs_code', ...NO_VALUE, error: 'disconnected' });
        writeDeviceId(null).catch(() => {});
        return;
      }
      forgetValue();
      update({ phase: 'no_data', ...NO_VALUE });
    };

    const connect = async () => {
      const gen = ++generation;
      teardown();
      if (cancelled) return;
      connectedUser = undefined;
      // A value already on screen stays there (no flicker on foreground).
      setState((s) => (cancelled ? s : { ...s, phase: s.payload === null ? 'signing_in' : s.phase, error: null }));
      const signIn = await ensureSignedIn();
      if (!current(gen)) return;
      if (signIn === 'failed') {
        update({ phase: 'error', error: 'anonymous_sign_in_failed' });
        return;
      }
      if (signIn === 'needs_login') {
        connectedUser = null;
        forgetValue();
        update({ phase: 'needs_login', ...NO_VALUE, error: null });
        return;
      }
      connectedUser = currentUserId;
      if (!deviceId) {
        update({ phase: 'needs_code', ...NO_VALUE, error: disconnectNotice });
        return;
      }
      setState((s) => (cancelled ? s : { ...s, phase: s.payload === null ? 'connecting' : s.phase, error: null }));
      const id = deviceId;
      teardown();
      // A unique topic per subscription: a channel being removed and its
      // replacement never share a name.
      // replication_ready: the server sends a "system" event once the
      // replication stream behind postgres_changes is ready (see below).
      const ch = supabase
        .channel(`device-${id}-${Date.now()}-${Math.random().toString(36).slice(2)}`, { config: { broadcast: { replication_ready: true } } })
        .on('postgres_changes', { event: '*', schema: 'public', table: STATE_TABLE, filter: `device_id=eq.${id}` }, (change) => {
          if (!current(gen) || channel !== ch) return;
          if (change.eventType === 'DELETE') {
            // DELETE events are not filtered by RLS or by the subscription
            // filter: every subscriber sees every deleted row's id. Only ours counts.
            const old = change.old as Partial<Row> | undefined;
            if (old?.device_id !== id) return;
            forgetValue();
            update({ phase: 'no_data', ...NO_VALUE });
            readLatest(id, gen);
            return;
          }
          const row = change.new as Partial<Row> | undefined;
          if (row && typeof row.updated_at === 'string') accept(row as Row, true);
        })
        .on('system', {}, (message: { status?: string } | undefined) => {
          // The stream is ready: anything that changed before it is read now.
          if (current(gen) && channel === ch && message?.status === 'ok') readLatest(id, gen, true);
        });
      channel = ch;
      ch.subscribe((status) => {
        if (!current(gen) || channel !== ch) return;
        if (status === 'SUBSCRIBED') {
          failures = 0;
          // Back from "offline": a value already shown is live again (its age decides).
          if (lastUpdatedAt !== null) update({ phase: 'live' });
          recheck.current = () => {
            readLatest(id, gen);
          };
          // SUBSCRIBED does not mean changes are streaming yet (see
          // CATCH_UP_READS_MS): read now, again shortly after, and then
          // periodically while the app is in the foreground.
          readLatest(id, gen);
          for (const t of readTimers) clearTimeout(t);
          readTimers = CATCH_UP_READS_MS.map((ms) => setTimeout(() => readLatest(id, gen, true), ms));
          if (safetyTimer) clearInterval(safetyTimer);
          safetyTimer = setInterval(() => {
            if (AppState.currentState === 'active') readLatest(id, gen, true);
          }, SAFETY_READ_MS);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          goOffline(gen);
        }
      });
    };

    connect();

    // Back in the foreground: the socket may have been dropped while asleep.
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active' && !cancelled) {
        failures = 0;
        connect();
      }
    });

    // Another user signed in, or signed out: the subscription and the device
    // access belonged to the previous one. Deferred: supabase-js must not be
    // called from inside its own auth callback.
    const { data: auth } = supabase.auth.onAuthStateChange((_event, session) => {
      const uid = session?.user?.id ?? null;
      if (cancelled || connectedUser === undefined || uid === connectedUser) return;
      setTimeout(() => {
        if (!cancelled) connect();
      }, 0);
    });

    return () => {
      cancelled = true;
      generation += 1;
      appState.remove();
      auth.subscription.unsubscribe();
      teardown();
    };
  }, [deviceId, attempt]);

  // A clock tick only while there is a value to age (ageMs is shown by screens).
  useEffect(() => {
    if (state.valueSinceLocalMs === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state.valueSinceLocalMs]);

  const ageMs = state.valueSinceLocalMs === null ? null : Math.max(0, now - state.valueSinceLocalMs);
  let phase = state.phase;
  if ((phase === 'live' || phase === 'stale') && ageMs !== null) phase = ageMs > staleAfterMs ? 'stale' : 'live';

  // Going stale: Realtime may have stopped because access was removed. Read
  // once to find out (the viewer check runs when no value is visible).
  const isStale = phase === 'stale';
  useEffect(() => {
    if (isStale) recheck.current?.();
  }, [isStale]);

  return { phase, payload: state.payload, updatedAt: state.updatedAt, ageMs, error: state.error, retry };
}

'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from './icons';

// "기기 연결" - the device link panel (docs/research/device-link-design.md),
// shown only for apps with a device feed. Server side: lib/device-link.ts and
// /api/projects/[slug]/device/*.
//
// The device key and the connection code are shown ONCE: they arrive in the
// response that issued them and live only in this page's memory (the
// workspace keeps them while the page is open, and warns before the page is
// left until the user confirms "기기에 넣었어요"). Nothing here stores them,
// puts them in a URL or sends them anywhere; "텍스트 파일로 저장" hands them
// to the user's own browser as a download.

type FieldType = 'number' | 'integer' | 'string' | 'boolean' | 'object' | 'array';
type ContractField = { name: string; type: FieldType; meaning: string; values?: string[]; example?: unknown };

export type PublicDeviceFeed = {
  contract: { fields: ContractField[]; accounts: boolean; staleAfterSeconds: number };
  pushUrl: string | null;
  payloadRules: string[] | null;
};

export type DeviceGuide = { sketch: string; curl: string; pushUrl: string; payloadRules: string[]; payloadExample: unknown };

/** What was issued in this page's lifetime (never persisted). */
export type IssuedDevice = {
  deviceKey?: string;
  claimCode?: string;
  claimCodeExpiresAt?: string | null;
  guide?: DeviceGuide | null;
};

type DeviceStatus = {
  available: boolean;
  message?: string;
  /** Why it is not available, in plain words. */
  reason?: string | null;
  maxDevices?: number;
  feed?: PublicDeviceFeed;
  /** The panel's last test value (never the device's own). */
  lastTestAt?: string | null;
  device: {
    /** The device's own last push; test values never change it. */
    lastSeenAt: string | null;
    todayCount: number;
    viewerCount: number;
    claimCodeExpiresAt: string | null;
    claimCodeActive: boolean;
  } | null;
};

const TYPE_LABEL: Record<FieldType, string> = {
  number: '숫자',
  integer: '정수',
  string: '글자',
  boolean: '참/거짓',
  object: '여러 값 묶음',
  array: '값 목록',
};

// Status polling: only while the tab is visible, every 15 s while the user
// is working in the panel, every 60 s after 3 idle minutes, and not at all
// after 10 idle minutes (until the next click, key or return to the tab).
// The server shares one answer per project for a few seconds anyway.
const POLL_ACTIVE_MS = 15_000;
const POLL_IDLE_MS = 60_000;
const IDLE_AFTER_MS = 3 * 60_000;
const STOP_AFTER_MS = 10 * 60_000;

// The test-value warning, per project: asked again when more phones are
// connected than when it was last confirmed, or after TEST_CONFIRM_MS.
const TEST_CONFIRM_MS = 5 * 60_000;
const testConfirmed = new Map<string, { phones: number; at: number }>();

function testNeedsConfirm(slug: string, phones: number): boolean {
  const last = testConfirmed.get(slug);
  return !last || phones > last.phones || Date.now() - last.at > TEST_CONFIRM_MS;
}

function rememberTestConfirm(slug: string, phones: number) {
  testConfirmed.set(slug, { phones, at: Date.now() });
}

function timeAgo(iso: string | null, now: number, none = '아직 없어요'): string {
  if (!iso) return none;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '알 수 없음';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 5) return '방금 전';
  if (s < 60) return `${s}초 전`;
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return new Date(t).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function untilText(iso: string | null | undefined): string {
  if (!iso) return '없음';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '알 수 없음';
  return `${new Date(t).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}까지`;
}

/** Select an element's text, so the user can copy it by hand. */
function selectText(id: string) {
  const el = document.getElementById(id);
  const sel = window.getSelection();
  if (!el || !sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Copies `text`; when the clipboard is blocked, selects element `selectId` and says so. */
function CopyButton({ text, selectId, label = '복사' }: { text: string; selectId: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state !== 'copied') return;
    const t = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <>
      <button
        type="button"
        className="device-button"
        onClick={async () => {
          try {
            if (!navigator.clipboard) throw new Error('no clipboard');
            await navigator.clipboard.writeText(text);
            setState('copied');
          } catch {
            selectText(selectId);
            setState('failed');
          }
        }}
      >
        {state === 'copied' ? '복사됨' : label}
      </button>
      {state === 'failed' && (
        <span className="device-copy-failed" role="status">
          복사하지 못했어요 · 선택된 글자를 직접 복사하세요
        </span>
      )}
    </>
  );
}

/**
 * Inline confirmation. Focus starts on the safe button (취소), Tab stays
 * inside, Esc cancels.
 */
function ConfirmBox({
  id,
  text,
  confirmLabel,
  danger,
  onConfirm,
  onCancel,
}: {
  id: string;
  text: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onCancel();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      (document.activeElement === cancelRef.current ? confirmRef : cancelRef).current?.focus();
    }
  };
  return (
    <div className="device-confirm" role="alertdialog" aria-modal="false" aria-labelledby={id} onKeyDown={onKeyDown}>
      <p id={id}>{text}</p>
      <div className="device-actions">
        <button ref={cancelRef} type="button" className="device-button" onClick={onCancel}>
          취소
        </button>
        <button ref={confirmRef} type="button" className={`device-button ${danger ? 'danger' : 'primary'}`} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

// Test form values are edited as text (numbers, JSON) or booleans.
type FormValues = Record<string, string | boolean>;

function initialValue(field: ContractField): string | boolean {
  const ex = field.example;
  switch (field.type) {
    case 'boolean':
      return typeof ex === 'boolean' ? ex : false;
    case 'number':
    case 'integer':
      return typeof ex === 'number' ? String(ex) : '0';
    case 'string':
      return typeof ex === 'string' ? ex : field.values?.[0] ?? '';
    case 'object':
      return ex && typeof ex === 'object' && !Array.isArray(ex) ? JSON.stringify(ex) : '{}';
    case 'array':
      return Array.isArray(ex) ? JSON.stringify(ex) : '[]';
  }
}

function buildPayload(fields: ContractField[], values: FormValues): { payload: Record<string, unknown> } | { error: string } {
  const payload: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.name];
    if (f.type === 'boolean') payload[f.name] = v === true;
    else if (f.type === 'string') payload[f.name] = String(v ?? '');
    else if (f.type === 'number' || f.type === 'integer') {
      const n = Number(String(v).trim());
      if (String(v).trim() === '' || !Number.isFinite(n)) return { error: `"${f.name}"에 숫자를 넣어주세요.` };
      if (f.type === 'integer' && !Number.isInteger(n)) return { error: `"${f.name}"에는 소수점 없는 숫자를 넣어주세요.` };
      payload[f.name] = n;
    } else {
      try {
        const parsed = JSON.parse(String(v));
        if (f.type === 'array' ? !Array.isArray(parsed) : !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
        payload[f.name] = parsed;
      } catch {
        return { error: `"${f.name}"의 값이 ${f.type === 'array' ? '목록' : '묶음'} 모양(JSON)이 아니에요.` };
      }
    }
  }
  return { payload };
}

/** 13-symbol code, grouped XXXX-XXXXX-XXXX (the CLI already sends it grouped). */
function groupedCode(code: string): string {
  const raw = code.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  return raw.length === 13 ? `${raw.slice(0, 4)}-${raw.slice(4, 9)}-${raw.slice(9)}` : code;
}

/** The panel's header (shared by both panels). */
function PanelHeader({ onClose }: { onClose: () => void }) {
  return (
    <header className="panel-header">
      <div className="panel-title">
        <Icon name="link" size={17} />
        <h2>기기 연결</h2>
      </div>
      <div className="panel-tools">
        <button className="icon-button" aria-label="기기 연결 닫기" onClick={onClose}>
          <Icon name="x" size={18} />
        </button>
      </div>
    </header>
  );
}

const INTRO = '기기(ESP32 등)가 보내는 값을 이 앱이 실시간으로 받아요. 기기에는 주소와 열쇠를, 앱에는 연결 코드를 한 번 넣으면 돼요.';

/**
 * A device app whose feed the platform cannot read right now (the server
 * has no service-role key): the panel stays, with the reason, instead of
 * disappearing.
 */
export function DeviceUnavailablePanel({ reason, onClose }: { reason: string; onClose: () => void }) {
  return (
    <section className="device-panel" aria-label="기기 연결">
      <PanelHeader onClose={onClose} />
      <div className="device-body">
        <p className="device-intro">{INTRO}</p>
        <div className="device-message error">
          <p>기기 연결을 아직 사용할 수 없어요.</p>
          <p className="device-reason">{reason}</p>
        </div>
      </div>
    </section>
  );
}

/** The once-only secrets as a text file the user saves themselves. */
function downloadSecrets(slug: string, issued: IssuedDevice, pushUrl: string | null) {
  const lines = [
    `기기 연결 · ${slug}`,
    '',
    pushUrl ? `주소: ${pushUrl}` : null,
    issued.deviceKey ? `기기 열쇠: ${issued.deviceKey}` : null,
    issued.claimCode ? `연결 코드: ${groupedCode(issued.claimCode)} (${untilText(issued.claimCodeExpiresAt)})` : null,
    '',
    '이 파일에는 기기 열쇠가 들어 있어요. 다른 사람에게 보내지 마세요.',
  ].filter((l): l is string => l !== null);
  const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `device-${slug}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DevicePanel({
  slug,
  feed: initialFeed,
  issued,
  notice,
  unsaved,
  onIssued,
  onAcknowledge,
  onClose,
}: {
  slug: string;
  feed: PublicDeviceFeed;
  issued: IssuedDevice | null;
  /** A message from the build (device could not be registered then). */
  notice: string | null;
  /** A key or code is on screen that the user has not confirmed putting in place. */
  unsaved: boolean;
  onIssued: (patch: IssuedDevice) => void;
  /** "기기에 넣었어요": the user has the key and code; the leave warning stops. */
  onAcknowledge: () => void;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [confirm, setConfirm] = useState<'rotate-key' | 'disconnect' | 'close' | null>(null);
  // A test value waiting for the "connected phones" confirmation.
  const [pendingTest, setPendingTest] = useState<Record<string, unknown> | null>(null);
  const [lastTestAt, setLastTestAt] = useState<string | null>(null);
  const [values, setValues] = useState<FormValues>(() =>
    Object.fromEntries(initialFeed.contract.fields.map((f) => [f.name, initialValue(f)]))
  );
  const lastActivity = useRef(0);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const onVisibility = () => {
      const shown = document.visibilityState === 'visible';
      if (shown) lastActivity.current = Date.now();
      setVisible(shown);
    };
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/projects/${slug}/device`, { cache: 'no-store' });
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !data) {
          setStatusError(data?.error ?? '기기 상태를 불러오지 못했어요.');
          return;
        }
        setStatus(data as DeviceStatus);
        setStatusError(null);
        setNow(Date.now());
      } catch {
        if (!cancelled) setStatusError('기기 상태를 불러오지 못했어요.');
      }
    })();
    const idle = Date.now() - lastActivity.current;
    const timer = idle < STOP_AFTER_MS ? setTimeout(() => setRefreshTick((n) => n + 1), idle < IDLE_AFTER_MS ? POLL_ACTIVE_MS : POLL_IDLE_MS) : undefined;
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [slug, refreshTick, visible]);

  // Any click or key in the panel counts as activity; it restarts polling
  // that stopped for idleness.
  const noteActivity = () => {
    const stopped = Date.now() - lastActivity.current >= STOP_AFTER_MS;
    lastActivity.current = Date.now();
    if (stopped) setRefreshTick((n) => n + 1);
  };

  const post = useCallback(
    async (action: string, body: Record<string, unknown>) => {
      setPending(action);
      setMessage(null);
      try {
        const res = await fetch(`/api/projects/${slug}/device/${action}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          cache: 'no-store',
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          const text = data?.error ?? '요청을 처리하지 못했어요. 잠시 후 다시 시도해주세요.';
          setMessage({ kind: 'error', text: data?.detail ? `${text} ${data.detail}` : text });
          return null;
        }
        setRefreshTick((n) => n + 1);
        return data as { issued?: IssuedDevice; viewersRemoved?: number; updatedAt?: string };
      } catch {
        setMessage({ kind: 'error', text: '서버와 연결하지 못했어요. 잠시 후 다시 시도해주세요.' });
        return null;
      } finally {
        setPending(null);
      }
    },
    [slug]
  );

  async function provision() {
    const data = await post('provision', {});
    if (data?.issued) {
      onIssued(data.issued);
      setMessage({ kind: 'ok', text: '기기를 등록했어요. 아래의 열쇠와 연결 코드는 지금 한 번만 보여요.' });
    }
  }

  async function rotateKey() {
    setConfirm(null);
    const data = await post('rotate-key', { confirm: true });
    if (data?.issued) {
      onIssued({ deviceKey: data.issued.deviceKey, guide: data.issued.guide ?? null });
      setMessage({ kind: 'ok', text: '새 열쇠를 발급했어요. 기기에 새 열쇠를 넣을 때까지 기기 값이 오지 않아요.' });
    }
  }

  async function rotateCode(disconnectAll: boolean) {
    setConfirm(null);
    const data = await post('rotate-code', disconnectAll ? { disconnectAll: true, confirm: true } : {});
    if (data?.issued) {
      onIssued({ claimCode: data.issued.claimCode, claimCodeExpiresAt: data.issued.claimCodeExpiresAt ?? null });
      setMessage({
        kind: 'ok',
        text: disconnectAll
          ? `모든 폰의 연결을 끊고 새 연결 코드를 발급했어요.${data.viewersRemoved ? ` (${data.viewersRemoved}대 끊김)` : ''}`
          : '새 연결 코드를 발급했어요. 이전 코드는 더 이상 쓸 수 없어요.',
      });
    }
  }

  async function deliverTest(payload: Record<string, unknown>) {
    setPendingTest(null);
    rememberTestConfirm(slug, status?.device?.viewerCount ?? 0);
    const data = await post('send-test', { payload });
    if (data) {
      setLastTestAt(data.updatedAt ?? new Date().toISOString());
      setMessage({ kind: 'ok', text: '시험 값을 보냈어요. 미리보기나 폰의 앱 화면이 바뀌는지 확인해보세요.' });
    }
  }

  function sendTest(override?: { name: string; value: string }) {
    const next = override ? { ...values, [override.name]: override.value } : values;
    if (override) setValues(next);
    const built = buildPayload(feed.contract.fields, next);
    if ('error' in built) {
      setMessage({ kind: 'error', text: built.error });
      return;
    }
    // Connected phones show a test value exactly like a real one: confirm,
    // then one tap sends until more phones connect or a few minutes pass.
    if (testNeedsConfirm(slug, status?.device?.viewerCount ?? 0)) {
      setMessage(null);
      setPendingTest(built.payload);
      return;
    }
    void deliverTest(built.payload);
  }

  function requestClose() {
    if (unsaved) setConfirm('close');
    else onClose();
  }

  const device = status?.device ?? null;
  const unavailable = status?.available === false;
  const feed = status?.feed ?? initialFeed;
  const guide = issued?.guide ?? null;
  const pushUrl = guide?.pushUrl ?? feed.pushUrl;
  const rules = guide?.payloadRules ?? feed.payloadRules;
  const busy = pending !== null;
  const codeExpiry = issued?.claimCode ? issued.claimCodeExpiresAt : device?.claimCodeExpiresAt;
  const testAt = [lastTestAt, status?.lastTestAt ?? null].filter((t): t is string => !!t).sort().pop() ?? null;
  const phones = device?.viewerCount ?? 0;

  return (
    <section className="device-panel" aria-label="기기 연결" onPointerDown={noteActivity} onKeyDown={noteActivity}>
      <PanelHeader onClose={requestClose} />

      <div className="device-body">
        {confirm === 'close' && (
          <ConfirmBox
            id="device-close-q"
            text="열쇠와 연결 코드를 기기와 앱에 넣었다고 아직 확인하지 않았어요. 칸을 닫아도 이 페이지에 있는 동안은 다시 열어 볼 수 있지만, 페이지를 떠나면 다시 볼 수 없어요. 닫을까요?"
            confirmLabel="닫기"
            onConfirm={() => {
              setConfirm(null);
              onClose();
            }}
            onCancel={() => setConfirm(null)}
          />
        )}

        <p className="device-intro">{INTRO}</p>

        <div className="device-live" aria-live="polite">
          {message && <p className={`device-message ${message.kind}`}>{message.text}</p>}
        </div>
        {notice && !issued && <p className="device-message error">{notice}</p>}

        {unsaved && issued && (
          <div className="device-saved-check" role="region" aria-label="열쇠와 코드 확인">
            <p>
              열쇠와 연결 코드는 이 페이지를 떠나면 다시 볼 수 없어요. 기기와 앱에 넣었거나 따로 저장했으면 확인을 눌러주세요.
            </p>
            <div className="device-actions">
              <button type="button" className="device-button" onClick={() => downloadSecrets(slug, issued, pushUrl)}>
                텍스트 파일로 저장
              </button>
              <button type="button" className="device-button primary" onClick={onAcknowledge}>
                기기에 넣었어요
              </button>
            </div>
          </div>
        )}

        {/* ---- 기기 상태 */}
        <section className="device-section" aria-labelledby="device-status-h">
          <h3 id="device-status-h">기기 상태</h3>
          {statusError && <p className="device-message error">{statusError}</p>}
          {!status && !statusError && <p className="device-muted">불러오는 중...</p>}
          {unavailable && (
            <div className="device-message error">
              <p>{status?.message ?? '기기 연결을 아직 사용할 수 없어요.'}</p>
              {status?.reason && <p className="device-reason">{status.reason}</p>}
            </div>
          )}
          {status?.available && !device && (
            <div className="device-empty">
              <p>아직 등록된 기기가 없어요.</p>
              <button type="button" className="device-button primary" disabled={busy} onClick={provision}>
                {pending === 'provision' ? '등록하는 중...' : '기기 등록하기'}
              </button>
            </div>
          )}
          {device && (
            <dl className="device-facts">
              <div>
                <dt>기기가 마지막으로 보낸 때</dt>
                <dd>{timeAgo(device.lastSeenAt, now, '기기에서 아직 값이 온 적 없어요')}</dd>
              </div>
              {testAt && (
                <div>
                  <dt>마지막 시험 값</dt>
                  <dd>
                    {timeAgo(testAt, now)}
                    <small>이 칸에서 보낸 값</small>
                  </dd>
                </div>
              )}
              <div>
                <dt>오늘 시도 횟수</dt>
                <dd>
                  {device.todayCount.toLocaleString('ko-KR')}회
                  <small>거절된 것도 포함</small>
                </dd>
              </div>
              <div>
                <dt>연결된 폰</dt>
                <dd>{phones}대</dd>
              </div>
              <div>
                <dt>연결 코드 기한</dt>
                <dd>{device.claimCodeActive ? untilText(device.claimCodeExpiresAt) : '만료됨 · 새 코드를 발급하세요'}</dd>
              </div>
            </dl>
          )}
        </section>

        {/* ---- 기기에 넣을 것 */}
        <section className="device-section" aria-labelledby="device-put-h">
          <h3 id="device-put-h">기기에 넣을 것</h3>
          <dl className="device-facts">
            <div>
              <dt>주소</dt>
              <dd id="device-push-url" className="device-mono">
                {pushUrl ?? (unavailable ? '기기 연결을 쓸 수 있게 되면 표시돼요' : status ? '주소를 아직 받지 못했어요' : '불러오는 중...')}
              </dd>
            </div>
          </dl>
          {pushUrl && (
            <div className="device-actions">
              <CopyButton text={pushUrl} selectId="device-push-url" label="주소 복사" />
            </div>
          )}

          <h4>기기 열쇠</h4>
          {issued?.deviceKey ? (
            <div className="device-secret">
              <code id="device-key" className="device-mono">
                {issued.deviceKey}
              </code>
              <CopyButton text={issued.deviceKey} selectId="device-key" />
              <p className="device-warning">
                이 열쇠는 지금 한 번만 보여요. 기기에 넣은 뒤에는 다시 볼 수 없고, 잃어버리면 아래의 “열쇠 다시 발급”으로 새로 받아야 해요. 다른 사람에게 보여주지 마세요.
              </p>
            </div>
          ) : (
            <p className="device-muted">열쇠는 발급할 때 한 번만 보여 드려요. 새 열쇠가 필요하면 아래의 “열쇠 다시 발급”을 누르세요.</p>
          )}

          <h4>보내는 값</h4>
          <div className="device-table-wrap">
            <table className="device-table">
              <thead>
                <tr>
                  <th scope="col">이름</th>
                  <th scope="col">종류</th>
                  <th scope="col">뜻</th>
                </tr>
              </thead>
              <tbody>
                {feed.contract.fields.map((f) => (
                  <tr key={f.name}>
                    <td className="device-mono">{f.name}</td>
                    <td>{TYPE_LABEL[f.type]}</td>
                    <td>
                      {f.meaning}
                      {f.values && <span className="device-values"> (기기가 보내는 글자 그대로: {f.values.join(' / ')})</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rules && rules.length > 0 && (
            <ul className="device-rules">
              {rules.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}

          <h4>예제 코드 (ESP32 · Arduino)</h4>
          {guide ? (
            <>
              <p className="device-note">
                Wi-Fi 이름(WIFI_SSID)과 비밀번호(WIFI_PASSWORD)는 직접 채워 넣어야 해요. 실제 센서 값은 buildPayload() 안에서 읽도록 바꿔주세요.
                이 예제는 아직 서버 인증서를 확인하지 않아요. 통신은 암호화되지만, 같은 네트워크에 있는 누군가가 열쇠를 가로챌 수 있어요.
              </p>
              <details className="device-code">
                <summary>예제 코드 보기</summary>
                <pre id="device-sketch">{guide.sketch}</pre>
              </details>
              <div className="device-actions">
                <CopyButton text={guide.sketch} selectId="device-sketch" label="예제 코드 복사" />
              </div>
              <h4>다른 기기용 (curl 한 줄)</h4>
              <pre id="device-curl" className="device-curl">
                {guide.curl}
              </pre>
              <div className="device-actions">
                <CopyButton text={guide.curl} selectId="device-curl" label="curl 복사" />
              </div>
            </>
          ) : (
            <p className="device-muted">예제 코드에는 열쇠가 들어 있어서 열쇠를 발급할 때 한 번만 보여 드려요.</p>
          )}
        </section>

        {/* ---- 앱에 넣을 것 */}
        <section className="device-section" aria-labelledby="device-app-h">
          <h3 id="device-app-h">앱에 넣을 것</h3>
          <p className="device-muted">앱을 처음 열면 연결 코드를 한 번 입력해요. 코드는 발급 후 24시간 동안 쓸 수 있어요.</p>
          {issued?.claimCode ? (
            <div className="device-secret">
              <code id="device-claim-code" className="device-code-big">
                {groupedCode(issued.claimCode)}
              </code>
              <CopyButton text={groupedCode(issued.claimCode)} selectId="device-claim-code" />
              <p className="device-code-expiry">기한: {untilText(codeExpiry)}</p>
              <p className="device-warning">이 코드도 지금 한 번만 보여요.</p>
            </div>
          ) : (
            <p className="device-muted">연결 코드는 발급할 때 한 번만 보여요. 새 코드가 필요하면 “다시 발급”을 누르세요.</p>
          )}
          <div className="device-actions">
            <button type="button" className="device-button" disabled={busy || !device} onClick={() => rotateCode(false)}>
              {pending === 'rotate-code' ? '발급하는 중...' : '다시 발급'}
            </button>
            <button type="button" className="device-button danger" disabled={busy || !device} onClick={() => setConfirm('disconnect')}>
              모든 폰 연결 끊기
            </button>
          </div>
          {confirm === 'disconnect' && (
            <ConfirmBox
              id="device-disconnect-q"
              text={`지금 연결된 폰 ${phones}대가 모두 끊기고, 새 연결 코드가 발급돼요. 계속 쓰려면 폰마다 새 코드를 다시 입력해야 해요. 계속할까요?`}
              confirmLabel="모두 끊기"
              danger
              onConfirm={() => rotateCode(true)}
              onCancel={() => setConfirm(null)}
            />
          )}
        </section>

        {/* ---- 시험 값 보내기 */}
        <section className="device-section" aria-labelledby="device-test-h">
          <h3 id="device-test-h">시험 값 보내기</h3>
          <p className="device-muted">
            기기를 등록한 뒤에는 실제 기기 없이도 값을 한 번 보내 앱이 어떻게 반응하는지 볼 수 있어요. 보낸 값은 연결된 폰에도 실제 값처럼 보여요.
          </p>
          <form
            className="device-form"
            onSubmit={(e) => {
              e.preventDefault();
              sendTest();
            }}
          >
            {feed.contract.fields.map((f) => (
              <div className="device-field" key={f.name}>
                <label htmlFor={`device-test-${f.name}`}>
                  <span className="device-mono">{f.name}</span> <small>{f.meaning}</small>
                </label>
                {f.type === 'string' && f.values ? (
                  <div className="device-choices" role="group" aria-label={`${f.name} 값을 골라 보내기`}>
                    {f.values.map((v) => (
                      <button
                        key={v}
                        id={v === f.values?.[0] ? `device-test-${f.name}` : undefined}
                        type="button"
                        className="device-button"
                        aria-pressed={values[f.name] === v}
                        disabled={busy || !device}
                        onClick={() => sendTest({ name: f.name, value: v })}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                ) : f.type === 'boolean' ? (
                  <input
                    id={`device-test-${f.name}`}
                    type="checkbox"
                    checked={values[f.name] === true}
                    onChange={(e) => setValues((cur) => ({ ...cur, [f.name]: e.target.checked }))}
                  />
                ) : (
                  <input
                    id={`device-test-${f.name}`}
                    className="device-input"
                    type="text"
                    inputMode={f.type === 'number' || f.type === 'integer' ? 'decimal' : undefined}
                    value={String(values[f.name] ?? '')}
                    onChange={(e) => setValues((cur) => ({ ...cur, [f.name]: e.target.value }))}
                  />
                )}
              </div>
            ))}
            <div className="device-actions">
              <button type="submit" className="device-button primary" disabled={busy || !device}>
                {pending === 'send-test' ? '보내는 중...' : '이 값 보내기'}
              </button>
            </div>
          </form>
          {pendingTest && (
            <ConfirmBox
              id="device-test-q"
              text={`연결된 폰 ${phones}대에 실제 값처럼 표시되고, 위험 값이면 진동이 울려요. 기기가 다음 값을 보낼 때까지 그대로 보여요. 보낼까요? (연결된 폰이 늘거나 5분이 지나면 다시 물어봐요.)`}
              confirmLabel="보내기"
              onConfirm={() => void deliverTest(pendingTest)}
              onCancel={() => setPendingTest(null)}
            />
          )}
        </section>

        {/* ---- 열쇠 다시 발급 */}
        <section className="device-section" aria-labelledby="device-key-h">
          <h3 id="device-key-h">열쇠 다시 발급</h3>
          <p className="device-muted">
            열쇠를 잃어버렸거나 다른 사람이 알게 됐을 때 써요. 새 열쇠를 발급하면 지금 열쇠는 바로 쓸 수 없게 되고, 기기에 새 열쇠를 넣을 때까지 기기 값이 오지 않아요.
          </p>
          <div className="device-actions">
            <button type="button" className="device-button danger" disabled={busy || !device} onClick={() => setConfirm('rotate-key')}>
              {pending === 'rotate-key' ? '발급하는 중...' : '열쇠 다시 발급'}
            </button>
          </div>
          {confirm === 'rotate-key' && (
            <ConfirmBox
              id="device-rotate-q"
              text="지금 기기는 새 열쇠로 다시 설정할 때까지 값을 보내지 못해요. 새 열쇠를 발급할까요?"
              confirmLabel="새 열쇠 발급"
              danger
              onConfirm={rotateKey}
              onCancel={() => setConfirm(null)}
            />
          )}
        </section>
      </div>
    </section>
  );
}

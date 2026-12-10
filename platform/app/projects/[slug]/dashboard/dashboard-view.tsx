'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { qrModules, qrPath } from '@/lib/qr';
import { fieldName, kindName } from '@/lib/app-data-words';
import { ModeSwitch } from '../mode-switch';
import { Dialog, formatValue, getJson, postJson, when } from './shared';
import { AppSections } from './app-sections';
import { OwnerCard, subjectJosa, type SharedInfo } from './owner-card';
import './dashboard.css';

// The app dashboard (page.tsx). Every number and row on it comes from real
// state; anything the platform cannot do yet is left out rather than shown.

export type AppState = {
  phase: 'building' | 'failed' | 'built' | 'not_built';
  failReason: string | null;
  builtAt: string | null;
  version: number | null;
  apk: 'building' | 'failed' | 'ready' | null;
};
type LogEntry = { at: string; text: string };
type ColumnType = 'text' | 'integer' | 'number' | 'boolean' | 'time' | 'uuid' | 'json' | 'binary' | 'list' | 'enum' | 'other';
type Column = { name: string; type: ColumnType; masked: boolean; secret?: boolean; owner: boolean; rowRef?: boolean; editable: boolean; nullable: boolean; allowed?: string[] };
type Kind = { key: string; rows: number; columns: Column[]; hasKey: boolean; timeline: boolean };
type Overview = {
  tables: Kind[];
  users: { count: number; list: { label: string; rows: number; lastAt: string | null }[] };
  days: { day: string; count: number }[];
  hasTimeline: boolean;
};
type Cell = string | number | boolean | null | { text: string; truncated: true };
type Row = { id: string | null; values: Record<string, Cell>; locked: string[] };
type RowsPage = { key: string; columns: Column[]; total: number; page: number; size: number; rows: Row[] };
type Impact = { exists: boolean; cascades: { key: string; count: number }[]; setsNull: { key: string; count: number }[]; blocks: { key: string; count: number }[]; unknown: boolean };
type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; data: T };

/** 을 / 를 for a word, by whether its last Hangul syllable has a final consonant. */
function objectJosa(word: string): string {
  const c = word.trim().slice(-1).charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28 === 0 ? '를' : '을';
  return '을(를)';
}

function cellText(cell: Cell, col: Column): string {
  return formatValue(cell, col.type === 'integer' || col.type === 'number');
}

export function DashboardView({
  slug,
  initialName,
  app,
  previewMode,
  initialPausedAt,
  initialLog,
  stateBroken: initialBroken,
}: {
  slug: string;
  initialName: string | null;
  app: AppState;
  previewMode: 'separate' | 'shared' | 'unavailable';
  initialPausedAt: string | null;
  initialLog: LogEntry[];
  /** The pause/history file exists but could not be read: the app link is blocked until the owner pauses or resumes. */
  stateBroken: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const displayName = name || '이름 없는 앱';
  const [pausedAt, setPausedAt] = useState(initialPausedAt);
  const [log, setLog] = useState(initialLog);
  // The app's own names for its kinds of data, from its dashboard spec (else the built-in words).
  const [labels, setLabels] = useState<Record<string, string>>({});
  const nounOf = (key: string) => labels[key] ?? kindName(key);
  const [stateBroken, setStateBroken] = useState(initialBroken);
  const [toast, setToast] = useState<string | null>(null);
  const [overview, setOverview] = useState<Load<Overview>>({ state: 'loading' });
  const [kind, setKind] = useState<string | null>(null);
  const [rows, setRows] = useState<Load<RowsPage> | null>(null);
  const [share, setShare] = useState<Load<{ url: string; expiresAt: number | null }> | null>(null);
  const [open, setOpen] = useState<{ row: Row; page: RowsPage } | null>(null);
  const [usersAll, setUsersAll] = useState(false);
  const shareRef = useRef<HTMLDivElement>(null);
  const ownerRef = useRef<HTMLElement>(null);
  // Multi-user apps only (GET .../shared-app): null for every other app, and
  // when its facts cannot be read - then no owner card is shown at all.
  const [shared, setShared] = useState<SharedInfo | null>(null);
  useEffect(() => {
    let live = true;
    getJson<SharedInfo | { shared: false }>(`/api/projects/${slug}/shared-app`).then((res) => {
      if (live && res.ok && res.data.shared) setShared(res.data);
    });
    return () => {
      live = false;
    };
  }, [slug]);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [pauseError, setPauseError] = useState<string | null>(null);
  const [draftName, setDraftName] = useState(initialName ?? '');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTyped, setDeleteTyped] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const built = app.phase === 'built' || (app.phase === 'failed' && !!app.builtAt);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  function applyOverview(res: Awaited<ReturnType<typeof getJson<Overview>>>) {
    setOverview(res.ok ? { state: 'ok', data: res.data } : { state: 'error', message: res.message });
    if (res.ok && res.data.tables.length > 0) {
      setKind((k) => (k && res.data.tables.some((t) => t.key === k) ? k : res.data.tables[0].key));
    }
  }
  const overviewUrl = `/api/projects/${slug}/app-data`;
  const rowsUrl = (key: string, page: number) => `/api/projects/${slug}/app-data/rows?table=${encodeURIComponent(key)}&page=${page}`;
  const applyRows = (res: Awaited<ReturnType<typeof getJson<RowsPage>>>) =>
    setRows(res.ok ? { state: 'ok', data: res.data } : { state: 'error', message: res.message });

  async function fetchOverview() {
    applyOverview(await getJson<Overview>(overviewUrl));
  }

  async function fetchRows(key: string, page: number) {
    applyRows(await getJson<RowsPage>(rowsUrl(key, page)));
  }

  useEffect(() => {
    let live = true;
    getJson<Overview>(overviewUrl).then((res) => live && applyOverview(res));
    return () => {
      live = false;
    };
    // Loaded once per app; actions refresh it themselves.
  }, [overviewUrl]);

  useEffect(() => {
    if (!kind) return;
    let live = true;
    getJson<RowsPage>(rowsUrl(kind, 0)).then((res) => live && applyRows(res));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  function chooseKind(key: string) {
    if (key === kind) return;
    setRows({ state: 'loading' });
    setKind(key);
  }

  function goPage(page: number) {
    if (!kind) return;
    setRows({ state: 'loading' });
    void fetchRows(kind, page);
  }

  function refreshAll() {
    setOverview({ state: 'loading' });
    void fetchOverview();
    if (kind && rows?.state === 'ok') {
      setRows({ state: 'loading' });
      void fetchRows(kind, rows.data.page);
    }
  }

  async function makeLink() {
    setShare({ state: 'loading' });
    const res = await getJson<{ url: string; expiresAt: number | null }>(`/api/projects/${slug}/preview-url`);
    if (!res.ok) return setShare({ state: 'error', message: '링크를 만들지 못했어요. 잠시 후 다시 시도해주세요.' });
    const url = res.data.url.startsWith('/') ? `${window.location.origin}${res.data.url}` : res.data.url;
    setShare({ state: 'ok', data: { url, expiresAt: res.data.expiresAt } });
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setToast('주소를 복사했어요.');
    } catch {
      setToast('복사하지 못했어요. 주소 칸을 눌러 직접 복사해주세요.');
    }
  }

  // ------------------------------------------------------------ to-do
  const ov = overview.state === 'ok' ? overview.data : null;
  const todos: { title: string; sub: string; action: ReactNode }[] = [];
  if (shared && shared.hasOwnerRole && !shared.ownerClaimed && built) {
    todos.push({
      title: `이 앱의 ${shared.ownerLabel}${subjectJosa(shared.ownerLabel)} 되어 주세요`,
      sub: `앱에 가입한 뒤 ${shared.ownerLabel} 코드를 넣으면 ${shared.ownerLabel} 화면을 쓸 수 있어요.`,
      action: (
        <button className="dash-btn dash-primary" onClick={() => ownerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
          방법 보기
        </button>
      ),
    });
  }
  if (app.phase === 'failed') {
    todos.push({
      title: '앱을 만들지 못했어요',
      sub: '만들기에서 다시 요청하면 처음부터 다시 만들어요.',
      action: <Link className="dash-btn dash-primary" href={`/projects/${slug}`}>다시 요청하기</Link>,
    });
  } else if (app.phase === 'not_built') {
    todos.push({
      title: '아직 앱을 만들지 않았어요',
      sub: '만들기에서 어떤 앱인지 설명해 주세요.',
      action: <Link className="dash-btn dash-primary" href={`/projects/${slug}`}>만들기로 가기</Link>,
    });
  }
  if (pausedAt) {
    todos.push({
      title: '앱이 잠시 멈춰 있어요',
      sub: '앱 주소로 들어오면 “잠시 멈춘 앱이에요” 화면이 나와요.',
      action: <button className="dash-btn" onClick={() => setPauseOpen(true)}>다시 시작하기</button>,
    });
  }
  if (built && ov && ov.tables.length > 0 && ov.users.count === 0) {
    todos.push(
      previewMode === 'separate'
        ? {
            title: '아직 데이터를 저장한 사람이 없어요',
            sub: '앱 주소를 보내면 다른 사람도 앱을 열어 볼 수 있어요.',
            action: (
              <button className="dash-btn" onClick={() => shareRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
                공유하기
              </button>
            ),
          }
        : {
            title: '아직 데이터를 저장한 사람이 없어요',
            sub: '미리보기에서 직접 가입하고 써 보면 여기에 나와요.',
            action: <Link className="dash-btn" href={`/projects/${slug}`}>미리보기로 가기</Link>,
          }
    );
  }

  // ------------------------------------------------------------ pause / rename / delete
  async function togglePause() {
    setPauseBusy(true);
    setPauseError(null);
    const res = await postJson<{ pausedAt: string | null; log: LogEntry[] }>(`/api/projects/${slug}/pause`, { paused: !pausedAt });
    setPauseBusy(false);
    if (!res.ok) return setPauseError(res.message);
    setPausedAt(res.data.pausedAt);
    setStateBroken(false);
    setLog(res.data.log);
    setPauseOpen(false);
    setToast(res.data.pausedAt ? '앱을 잠시 멈췄어요.' : '앱을 다시 시작했어요.');
  }

  async function rename() {
    setRenameBusy(true);
    setRenameError(null);
    const res = await postJson<{ app_name: string }>(`/api/projects/${slug}`, { app_name: draftName }, 'PATCH');
    setRenameBusy(false);
    if (!res.ok) return setRenameError(res.message);
    setName(res.data.app_name);
    setToast('이름을 바꿨어요.');
  }

  async function deleteApp() {
    setDeleteBusy(true);
    setDeleteError(null);
    const res = await getJson<{ ok: true }>(`/api/projects/${slug}`, { method: 'DELETE' });
    setDeleteBusy(false);
    if (!res.ok) return setDeleteError(res.message);
    router.push('/');
  }

  // ------------------------------------------------------------ render
  const pill =
    (pausedAt || stateBroken) && built ? (
      <span className="dash-pill dash-pillOff"><i aria-hidden />잠시 멈춰 있어요</span>
    ) : app.phase === 'built' ? (
      <span className="dash-pill dash-pillOk"><i aria-hidden />만들어져 있어요</span>
    ) : app.phase === 'building' ? (
      <span className="dash-pill dash-pillInfo"><i aria-hidden />만드는 중이에요</span>
    ) : app.phase === 'failed' ? (
      <span className="dash-pill dash-pillBad"><i aria-hidden />만들지 못했어요</span>
    ) : (
      <span className="dash-pill dash-pillOff"><i aria-hidden />아직 만들지 않았어요</span>
    );

  const currentKind = ov?.tables.find((t) => t.key === kind) ?? null;

  return (
    <div className="dash-page">
      <header className="dash-topbar">
        <div className="dash-brand">
          <Link className="dash-back" href="/" aria-label="시작 화면으로">
            ←
          </Link>
          <h1>{displayName}</h1>
        </div>
        <ModeSwitch slug={slug} current="dashboard" />
      </header>

      <main className="dash-main">
        <div className="dash-grid2">
          <div className="dash-col">
            <section className="dash-card" aria-labelledby="st-h">
              <div className="dash-cardHead">
                <h2 id="st-h">앱 상태</h2>
              </div>
              <div className="dash-cardBody">
                <div className="dash-status">{pill}</div>
                {app.phase === 'failed' && (
                  <p className="dash-why dash-whyBad">
                    {app.failReason}
                    {app.builtAt ? ' 이전에 만든 앱은 그대로 열려요.' : ''}
                  </p>
                )}
                {app.phase === 'building' && <p className="dash-note">다 만들면 만들기 화면에서 바로 볼 수 있어요.</p>}
                {stateBroken && (
                  <p className="dash-why dash-whyBad" role="alert">
                    이 앱의 멈춤 설정을 읽지 못했어요. 안전하게 앱 주소를 막아 두었어요. 아래 ‘앱 관리’에서 멈추기나 다시 시작하기를 누르면 설정을
                    새로 저장해요. 그동안 이 대시보드에서 바꾼 기록은 남지 않아요.
                  </p>
                )}
                {pausedAt && built && (
                  <p className="dash-why dash-whyOff">
                    {when(pausedAt)}에 멈췄어요. 앱 주소로 들어오면 앱 대신 “잠시 멈춘 앱이에요” 화면이 나와요. 데이터는 그대로 있어요.
                  </p>
                )}
                <dl className="dash-facts">
                  {app.version !== null && (
                    <div className="dash-fact">
                      <dt>버전</dt>
                      <dd>{app.version}번째로 만든 앱</dd>
                    </div>
                  )}
                  <div className="dash-fact">
                    <dt>마지막으로 만든 때</dt>
                    <dd>{app.builtAt ? when(app.builtAt) : '아직 없어요'}</dd>
                  </div>
                  {app.apk && (
                    <div className="dash-fact">
                      <dt>설치 파일(APK)</dt>
                      <dd>{app.apk === 'ready' ? '만들어져 있어요' : app.apk === 'building' ? '만드는 중이에요' : '만들지 못했어요. 만들기 화면에서 다시 만들 수 있어요.'}</dd>
                    </div>
                  )}
                </dl>
              </div>
            </section>

            <section className="dash-card" aria-labelledby="todo-h">
              <div className="dash-cardHead">
                <h2 id="todo-h">할 일</h2>
                {todos.length > 0 && <small>{todos.length}개</small>}
              </div>
              {todos.length > 0 ? (
                <ul className="dash-todo">
                  {todos.map((t) => (
                    <li key={t.title}>
                      <div className="dash-todoText">
                        <b>{t.title}</b>
                        <span>{t.sub}</span>
                      </div>
                      {t.action}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="dash-empty">
                  <b>지금 할 일이 없어요</b>
                  {overview.state === 'loading' ? '앱 데이터를 불러오는 중이에요…' : '앱 상태와 데이터에서 할 일이 생기면 여기에 나와요.'}
                </div>
              )}
            </section>
          </div>

          <section className="dash-card" aria-labelledby="share-h" ref={shareRef}>
            <div className="dash-cardHead">
              <h2 id="share-h">앱 보내기</h2>
            </div>
            <div className="dash-cardBody">
              {!built ? (
                <p className="dash-note">앱을 만들고 나면 여기서 앱 주소를 보낼 수 있어요.</p>
              ) : previewMode === 'unavailable' ? (
                <p className="dash-note">지금은 서버 설정 때문에 앱 주소를 만들 수 없어요.</p>
              ) : previewMode === 'shared' ? (
                <>
                  <p className="dash-note">
                    지금 설정에서는 앱 주소가 이 계정으로 로그인한 브라우저에서만 열려요. 다른 사람에게 보내도 열리지 않아요.
                  </p>
                  <a className="dash-btn" href={`/preview/${slug}`} target="_blank" rel="noopener">
                    새 창에서 앱 열기
                  </a>
                </>
              ) : share?.state === 'ok' ? (
                <ShareLink url={share.data.url} expiresAt={share.data.expiresAt} paused={!!pausedAt} onCopy={copy} onRenew={makeLink} />
              ) : (
                <>
                  <p className="dash-note">
                    링크를 만들면 받은 사람 누구나 그 링크로 앱을 열 수 있어요. 링크는 만든 때부터 2시간 동안 열려요.
                  </p>
                  {share?.state === 'error' && <p className="dash-error" role="alert">{share.message}</p>}
                  <button className="dash-btn dash-primary" onClick={makeLink} disabled={share?.state === 'loading'}>
                    {share?.state === 'loading' ? '링크를 만드는 중이에요…' : '보낼 링크 만들기'}
                  </button>
                </>
              )}
            </div>
          </section>
        </div>

        {shared && built && (
          <OwnerCard
            ref={ownerRef}
            slug={slug}
            info={shared}
            onToast={setToast}
            onClaimed={() => setShared({ ...shared, ownerClaimed: true })}
            onInfo={(patch) => setShared({ ...shared, ...patch })}
          />
        )}

        <AppSections slug={slug} onToast={setToast} onLog={setLog} onLabels={setLabels} />

        <div className="dash-col">
          <section className="dash-card" aria-labelledby="users-h">
            <div className="dash-cardHead">
              <h2 id="users-h">사용자</h2>
              <small>데이터를 저장한 사람만 셀 수 있어요</small>
            </div>
            <div className="dash-cardBody">
              {shared && (
                <div>
                  {shared.members && (
                    <p style={{ margin: 0 }}>
                      이 앱에 가입한 사람 <b>{shared.members.active}명</b>
                      {shared.members.suspended > 0 ? ` · 정지된 사람 ${shared.members.suspended}명` : ''}
                    </p>
                  )}
                  {shared.roles.length > 0 && (
                    <p className="dash-note">
                      역할: {shared.roles.map((r) => `${r.label} ${r.count}명${r.max ? ` (최대 ${r.max}명)` : ''}`).join(' · ')}
                    </p>
                  )}
                </div>
              )}
              {overview.state === 'loading' ? (
                <div className="dash-skeleton" aria-label="불러오는 중이에요" />
              ) : overview.state === 'error' ? (
                <p className="dash-error" role="alert">{overview.message}</p>
              ) : ov && ov.users.count === 0 ? (
                <p className="dash-note">아직 이 앱에 무언가를 저장한 사람이 없어요. 가입만 하고 아무것도 저장하지 않은 사람은 여기에 나오지 않아요.</p>
              ) : ov ? (
                <>
                  <p style={{ margin: 0 }}>
                    <span className="dash-bigNumber">{ov.users.count}명</span>
                  </p>
                  <p className="dash-note">이름과 연락처 대신 사용자 1, 2처럼 번호로 보여 줘요. 처음 저장한 순서대로 번호가 붙어요.</p>
                  <ul className="dash-list">
                    {(usersAll ? ov.users.list : ov.users.list.slice(0, 5)).map((u) => (
                      <li key={u.label}>
                        <b>{u.label}</b>
                        <span className="dash-muted">
                          항목 {u.rows}개 · 마지막 활동 {u.lastAt ? when(u.lastAt) : '알 수 없어요'}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {ov.users.list.length > 5 && (
                    <button className="dash-btn dash-quiet" onClick={() => setUsersAll((v) => !v)} aria-expanded={usersAll}>
                      {usersAll ? '접기' : `모두 보기 (${ov.users.list.length}명)`}
                    </button>
                  )}
                </>
              ) : null}
            </div>
          </section>

        </div>

        <section className="dash-card" aria-labelledby="data-h">
          <div className="dash-cardHead">
            <h2 id="data-h">모든 데이터</h2>
            <small>앱을 쓰는 사람이 저장한 것</small>
          </div>
          <div className="dash-cardBody">
            {overview.state === 'loading' ? (
              <div className="dash-skeleton" aria-label="불러오는 중이에요" />
            ) : overview.state === 'error' ? (
              <>
                <p className="dash-error" role="alert">{overview.message}</p>
                <div className="dash-actions">
                  <button className="dash-btn" onClick={refreshAll}>다시 불러오기</button>
                </div>
              </>
            ) : ov && ov.tables.length === 0 ? (
              <div className="dash-empty">
                <b>이 앱은 데이터를 서버에 저장하지 않아요</b>
                {built ? '저장하는 내용이 있다면 앱을 쓰는 사람의 휴대폰 안에만 있어서 여기서 볼 수 없어요.' : '앱을 만들고 나면 여기에 나와요.'}
              </div>
            ) : ov ? (
              <>
                <div className="dash-chips" role="group" aria-label="데이터 종류">
                  {ov.tables.map((t) => (
                    <button key={t.key} className="dash-chip" aria-pressed={t.key === kind} onClick={() => chooseKind(t.key)}>
                      {nounOf(t.key)} <span>{t.rows}개</span>
                    </button>
                  ))}
                </div>
                {currentKind?.columns.some((c) => c.masked || c.secret || c.type === 'uuid') && (
                  <p className="dash-note">전화번호·이메일·주소·이름·위치처럼 개인 정보로 보이는 값은 가려서 보여 주고, 비밀번호·토큰 같은 값은 보여 주지 않아요. 사람은 ‘사용자 1’처럼, 그 밖의 번호는 #으로 시작하는 짧은 표시로 바꿔 보여 줘요. 가린 칸은 여기서 고칠 수 없어요.</p>
                )}
                <RowsList
                  rows={rows}
                  kindLabel={kind ? nounOf(kind) : ''}
                  onOpen={(row, page) => setOpen({ row, page })}
                  onPage={goPage}
                />
                <div className="dash-actions">
                  <button className="dash-btn dash-quiet" onClick={refreshAll}>새로 불러오기</button>
                </div>
              </>
            ) : null}
          </div>
        </section>

        <section className="dash-card" aria-labelledby="log-h">
          <div className="dash-cardHead">
            <h2 id="log-h">바꾼 기록</h2>
            <small>이 대시보드에서 바꾼 것만 남아요</small>
          </div>
          <div className="dash-cardBody">
            {log.length === 0 ? (
              <p className="dash-note">아직 이 대시보드에서 바꾼 것이 없어요. 앱 안에서 사용자가 바꾼 것은 여기에 나오지 않아요.</p>
            ) : (
              <ul className="dash-list">
                {log.slice(0, 20).map((e, i) => (
                  <li key={`${e.at}-${i}`}>
                    <span>{e.text}</span>
                    <span className="dash-muted">{when(e.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="dash-card" aria-labelledby="manage-h">
          <div className="dash-cardHead">
            <h2 id="manage-h">앱 관리</h2>
          </div>
          <div className="dash-cardBody">
            <form
              className="dash-field"
              onSubmit={(e) => {
                e.preventDefault();
                void rename();
              }}
            >
              <label htmlFor="rename">앱 이름</label>
              <div className="dash-actions">
                <input id="rename" className="dash-input" style={{ flex: '1 1 200px', width: 'auto' }} value={draftName} maxLength={60} onChange={(e) => setDraftName(e.target.value)} />
                <button className="dash-btn" type="submit" disabled={renameBusy || !draftName.trim() || draftName.trim() === (name ?? '')}>
                  {renameBusy ? '바꾸는 중이에요…' : '이름 바꾸기'}
                </button>
              </div>
              {renameError && <p className="dash-error" role="alert">{renameError}</p>}
            </form>
            <div className="dash-actions">
              <button className="dash-btn" onClick={() => setPauseOpen(true)} disabled={!built}>
                {pausedAt ? '다시 시작하기' : '잠시 멈추기'}
              </button>
              <button className="dash-btn dash-danger" onClick={() => setDeleteOpen(true)}>
                앱 지우기
              </button>
            </div>
          </div>
        </section>
      </main>

      {open && (
        <RowDialog
          slug={slug}
          kindKey={open.page.key}
          nounOf={nounOf}
          page={open.page}
          row={open.row}
          onClose={() => setOpen(null)}
          onDone={(message, newLog) => {
            setOpen(null);
            setToast(message);
            if (newLog) setLog(newLog);
            refreshAll();
          }}
        />
      )}

      <Dialog open={pauseOpen} onClose={() => setPauseOpen(false)} labelledBy="pause-h">
        <h2 id="pause-h">{pausedAt ? '앱을 다시 시작할까요?' : '앱을 잠시 멈출까요?'}</h2>
        {pausedAt ? (
          <p className="dash-note">다시 시작하면 앱 주소로 들어온 사람이 바로 앱을 열 수 있어요.</p>
        ) : (
          <>
            <p style={{ margin: 0 }}>멈추면 이렇게 돼요.</p>
            <ul className="dash-changes">
              <li>앱 주소로 들어오면 앱 대신 “잠시 멈춘 앱이에요” 화면이 나와요. 만들기 화면의 미리보기도 마찬가지예요.</li>
              <li>저장된 데이터는 지워지지 않아요.</li>
            </ul>
            <p style={{ margin: 0 }}>멈추지 않는 것도 있어요.</p>
            <ul className="dash-changes">
              <li>이미 휴대폰에 설치한 앱(APK)은 계속 열리고, 데이터도 계속 저장돼요.</li>
              <li>이미 열어 둔 앱 화면은 새로 고치기 전까지 계속 쓸 수 있어요.</li>
            </ul>
          </>
        )}
        {pauseError && <p className="dash-error" role="alert">{pauseError}</p>}
        <div className="dash-actions">
          <button className="dash-btn dash-primary" onClick={togglePause} disabled={pauseBusy}>
            {pauseBusy ? '바꾸는 중이에요…' : pausedAt ? '다시 시작하기' : '멈추기'}
          </button>
          <button className="dash-btn" onClick={() => setPauseOpen(false)}>취소</button>
        </div>
      </Dialog>

      <Dialog
        open={deleteOpen}
        onClose={() => {
          setDeleteOpen(false);
          setDeleteTyped('');
        }}
        labelledBy="del-h"
      >
        <h2 id="del-h">앱을 지울까요?</h2>
        <ul className="dash-changes">
          <li>앱의 코드, 미리보기, 만들기 대화가 모두 사라지고 되돌릴 수 없어요.</li>
          <li>앱을 쓰는 사람이 저장한 데이터는 지금은 함께 지워지지 않고 서버에 남아요. 앱을 지운 뒤에는 이 대시보드에서 볼 수도, 지울 수도 없어요.</li>
          <li>이미 휴대폰에 설치한 앱(APK)은 지워지지 않아요.</li>
        </ul>
        <div className="dash-field">
          <label htmlFor="del-name">지우려면 앱 이름 “{displayName}”{objectJosa(displayName)} 똑같이 적어 주세요.</label>
          <input id="del-name" className="dash-input" value={deleteTyped} onChange={(e) => setDeleteTyped(e.target.value)} autoComplete="off" />
        </div>
        {deleteError && <p className="dash-error" role="alert">{deleteError}</p>}
        <div className="dash-actions">
          <button
            className="dash-btn dash-primary"
            autoFocus
            onClick={() => {
              setDeleteOpen(false);
              setDeleteTyped('');
            }}
          >
            취소
          </button>
          <button className="dash-btn dash-danger" onClick={deleteApp} disabled={deleteBusy || deleteTyped.trim() !== displayName}>
            {deleteBusy ? '지우는 중이에요…' : '앱 지우기'}
          </button>
        </div>
      </Dialog>

      <div aria-live="polite" role="status">
        {toast && <div className="dash-toast">{toast}</div>}
      </div>
    </div>
  );
}

function ShareLink({
  url,
  expiresAt,
  paused,
  onCopy,
  onRenew,
}: {
  url: string;
  expiresAt: number | null;
  paused: boolean;
  onCopy: (text: string) => void;
  onRenew: () => void;
}) {
  const qr = useMemo(() => {
    const modules = qrModules(url);
    return modules ? qrPath(modules) : null;
  }, [url]);
  const until = expiresAt ? new Date(expiresAt).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;
  return (
    <>
      <div className="dash-share">
        {qr && (
          <svg className={`dash-qr ${paused ? 'dash-paused' : ''}`} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="앱 주소 QR 코드">
            <rect width={qr.size} height={qr.size} fill="#fff" />
            <path d={qr.d} fill="#000" />
          </svg>
        )}
        <div className="dash-linkbox">
          <label className="dash-note" htmlFor="share-url">앱 주소</label>
          <input id="share-url" className="dash-input" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          <div className="dash-actions">
            <button className="dash-btn dash-primary" onClick={() => onCopy(url)}>주소 복사</button>
            <button className="dash-btn" onClick={onRenew}>새 링크 만들기</button>
          </div>
        </div>
      </div>
      <p className="dash-note">
        {until ? `이 링크는 ${until}까지 열려요. 그 뒤에는 여기서 새 링크를 만들어 보내야 해요.` : ''} 링크를 받은 사람 누구나 그동안 앱을 열 수 있어요.
        {paused ? ' 지금은 앱이 멈춰 있어서 링크로 들어와도 앱이 열리지 않아요.' : ''}
      </p>
    </>
  );
}

function summaryColumns(page: RowsPage): Column[] {
  const pkLike = (c: Column) => c.name === 'id' || (c.type === 'uuid' && !c.owner);
  return page.columns.filter((c) => !pkLike(c) && c.type !== 'json' && c.type !== 'binary').slice(0, 4);
}

function RowsList({
  rows,
  kindLabel,
  onOpen,
  onPage,
}: {
  rows: Load<RowsPage> | null;
  kindLabel: string;
  onOpen: (row: Row, page: RowsPage) => void;
  onPage: (page: number) => void;
}) {
  if (!rows || rows.state === 'loading') {
    return (
      <div aria-busy="true" aria-label="불러오는 중이에요" className="dash-rows">
        <div className="dash-skeleton" />
        <div className="dash-skeleton" />
      </div>
    );
  }
  if (rows.state === 'error') return <p className="dash-error" role="alert">{rows.message}</p>;
  const page = rows.data;
  if (page.total === 0) {
    return (
      <div className="dash-empty">
        <b>아직 {kindLabel} 항목이 없어요</b>
        앱을 쓰는 사람이 저장하면 여기에 모여요.
      </div>
    );
  }
  const cols = summaryColumns(page);
  const pages = Math.max(1, Math.ceil(page.total / page.size));
  const from = page.page * page.size + 1;
  return (
    <>
      <p className="dash-note">
        전체 {page.total}개{pages > 1 ? ` · ${from}–${from + page.rows.length - 1}번째` : ''} · 최근에 만든 것부터 보여 줘요. 눌러서 자세히 보고 고치거나 지울 수 있어요.
      </p>
      <ul className="dash-rows">
        {page.rows.map((row, i) => (
          <li key={row.id ?? `r${i}`}>
            <button className="dash-rowButton" onClick={() => onOpen(row, page)}>
              {cols.map((c) => (
                <span className="dash-cell" key={c.name}>
                  <small>{fieldName(c.name)}</small>
                  <span>{cellText(row.values[c.name], c)}</span>
                </span>
              ))}
              {cols.length === 0 && <span className="dash-cell">항목 {from + i}</span>}
            </button>
          </li>
        ))}
      </ul>
      {pages > 1 && (
        <div className="dash-pager">
          <button className="dash-btn" disabled={page.page === 0} onClick={() => onPage(page.page - 1)}>이전</button>
          <span>
            {page.page + 1} / {pages}쪽
          </span>
          <button className="dash-btn" disabled={page.page >= pages - 1} onClick={() => onPage(page.page + 1)}>다음</button>
        </div>
      )}
    </>
  );
}

type Stage = { kind: 'view' } | { kind: 'confirm-edit' } | { kind: 'confirm-delete'; impact: Load<Impact> };

function RowDialog({
  slug,
  kindKey,
  nounOf,
  page,
  row,
  onClose,
  onDone,
}: {
  slug: string;
  kindKey: string;
  nounOf: (key: string) => string;
  page: RowsPage;
  row: Row;
  onClose: () => void;
  onDone: (message: string, log: LogEntry[] | null) => void;
}) {
  const noun = nounOf(kindKey);
  const [stage, setStage] = useState<Stage>({ kind: 'view' });
  const [drafts, setDrafts] = useState<Record<string, string | boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canAct = row.id !== null;
  const editable = (c: Column) => {
    const v = row.values[c.name];
    return canAct && c.editable && !row.locked.includes(c.name) && !(v !== null && typeof v === 'object');
  };

  const original = (c: Column): string | boolean => {
    const v = row.values[c.name];
    if (c.type === 'boolean') return v === true;
    return v === null || v === undefined ? '' : String(v);
  };
  const changes = page.columns
    .filter((c) => editable(c) && c.name in drafts && drafts[c.name] !== original(c))
    .map((c) => ({ col: c, from: row.values[c.name], to: drafts[c.name] }));
  const badNumber = changes.find(
    ({ col, to }) => (col.type === 'integer' && !/^-?\d{1,18}$/.test(String(to))) || (col.type === 'number' && !/^-?\d{1,15}(\.\d{1,10})?$/.test(String(to)))
  );

  async function startDelete() {
    setError(null);
    setStage({ kind: 'confirm-delete', impact: { state: 'loading' } });
    const res = await postJson<Impact>(`/api/projects/${slug}/app-data/row`, { action: 'impact', table: kindKey, id: row.id });
    setStage({ kind: 'confirm-delete', impact: res.ok ? { state: 'ok', data: res.data } : { state: 'error', message: res.message } });
  }

  async function run(action: 'delete' | 'update') {
    setBusy(true);
    setError(null);
    const body =
      action === 'delete'
        ? { action, table: kindKey, id: row.id }
        : {
            action,
            table: kindKey,
            id: row.id,
            changes: changes.map(({ col, from, to }) => ({
              column: col.name,
              value: col.type === 'boolean' ? to === true : to,
              expect: from === undefined ? null : from,
            })),
          };
    const res = await postJson<{ message: string; log: LogEntry[] | null; logSaved: boolean }>(`/api/projects/${slug}/app-data/row`, body);
    setBusy(false);
    if (!res.ok) return setError(res.message);
    onDone(res.data.logSaved ? res.data.message : `${res.data.message} 다만 바꾼 기록은 남기지 못했어요.`, res.data.log);
  }

  const show = (v: unknown) => (v === null || v === undefined || v === '' ? '(비어 있음)' : typeof v === 'boolean' ? (v ? '예' : '아니요') : `“${String(v)}”`);

  return (
    <Dialog open onClose={onClose} labelledBy="row-h">
      {stage.kind === 'view' && (
        <>
          <h2 id="row-h">{noun} 항목</h2>
          {!canAct && <p className="dash-note">이 종류의 항목은 하나씩 구별할 방법이 없어서 보기만 할 수 있어요.</p>}
          <dl className="dash-fields">
            {page.columns.map((c) => {
              const id = `f-${c.name}`;
              if (!editable(c)) {
                return (
                  <div className="dash-field" key={c.name}>
                    <dt>{fieldName(c.name)}</dt>
                    <dd>{cellText(row.values[c.name], c)}</dd>
                  </div>
                );
              }
              const value = c.name in drafts ? drafts[c.name] : original(c);
              return (
                <div className="dash-field" key={c.name}>
                  {c.type === 'boolean' ? (
                    <>
                      <dt id={`${id}-l`}>{fieldName(c.name)}</dt>
                      <dd>
                        <label className="dash-check">
                          <input type="checkbox" aria-labelledby={`${id}-l`} checked={value === true} onChange={(e) => setDrafts((d) => ({ ...d, [c.name]: e.target.checked }))} />
                          {value === true ? '예' : '아니요'}
                        </label>
                      </dd>
                    </>
                  ) : (
                    <>
                      <dt>
                        <label htmlFor={id}>{fieldName(c.name)}</label>
                      </dt>
                      <dd>
                        {c.allowed ? (
                          // A fixed list of values (the app's own rule): only those can be chosen.
                          <select id={id} className="dash-input" value={String(value)} onChange={(e) => setDrafts((d) => ({ ...d, [c.name]: e.target.value }))}>
                            {!c.allowed.includes(String(value)) && <option value={String(value)}>{String(value) || '(비어 있음)'}</option>}
                            {c.allowed.map((v) => (
                              <option key={v} value={v}>{v}</option>
                            ))}
                          </select>
                        ) : (
                          <input
                            id={id}
                            className="dash-input"
                            inputMode={c.type === 'text' || c.type === 'enum' ? undefined : 'decimal'}
                            value={String(value)}
                            maxLength={2000}
                            onChange={(e) => setDrafts((d) => ({ ...d, [c.name]: e.target.value }))}
                          />
                        )}
                      </dd>
                    </>
                  )}
                </div>
              );
            })}
          </dl>
          {badNumber && <p className="dash-error" role="alert">‘{fieldName(badNumber.col.name)}’에는 숫자만 넣을 수 있어요.</p>}
          <div className="dash-actions">
            {canAct && (
              <button className="dash-btn dash-primary" disabled={changes.length === 0 || !!badNumber} onClick={() => setStage({ kind: 'confirm-edit' })}>
                바꾼 내용 저장
              </button>
            )}
            <button className="dash-btn" onClick={onClose}>닫기</button>
            {canAct && (
              <button className="dash-btn dash-danger" onClick={startDelete} style={{ marginLeft: 'auto' }}>
                이 항목 지우기
              </button>
            )}
          </div>
        </>
      )}

      {stage.kind === 'confirm-edit' && (
        <>
          <h2 id="row-h">이렇게 바꿀까요?</h2>
          <ul className="dash-changes">
            {changes.map(({ col, from, to }) => (
              <li key={col.name}>
                {fieldName(col.name)}: {show(from)} → {show(to)}
              </li>
            ))}
          </ul>
          <p className="dash-note">앱에서 이 항목을 다시 불러오면 바뀐 값이 보여요. 저장하면 되돌리는 기능은 없어요. 그 사이에 이 항목이 바뀌었다면 아무것도 바꾸지 않아요.</p>
          {error && <p className="dash-error" role="alert">{error}</p>}
          <div className="dash-actions">
            <button className="dash-btn dash-primary" onClick={() => run('update')} disabled={busy}>
              {busy ? '저장하는 중이에요…' : '저장하기'}
            </button>
            <button className="dash-btn" onClick={() => setStage({ kind: 'view' })} disabled={busy}>돌아가기</button>
          </div>
        </>
      )}

      {stage.kind === 'confirm-delete' && (
        <>
          <h2 id="row-h">이 {noun} 항목을 지울까요?</h2>
          {stage.impact.state === 'loading' ? (
            <p className="dash-note" aria-busy="true">지우면 무엇이 바뀌는지 확인하고 있어요…</p>
          ) : stage.impact.state === 'error' ? (
            <p className="dash-error" role="alert">{stage.impact.message}</p>
          ) : !stage.impact.data.exists ? (
            <p className="dash-error" role="alert">이 항목이 이미 없어요. 새로 불러와 주세요.</p>
          ) : (
            <>
              <ul className="dash-changes">
                <li>{noun} 항목 1개가 지워져요.</li>
                {stage.impact.data.cascades.map((c) => (
                  <li key={`c-${c.key}`}>딸린 {nounOf(c.key)} 항목 {c.count}개도 함께 지워져요.</li>
                ))}
                {stage.impact.data.cascades.length > 0 && <li>함께 지워지는 항목에 또 딸린 항목이 있으면 그것도 지워져요.</li>}
                {stage.impact.data.setsNull.map((c) => (
                  <li key={`n-${c.key}`}>{nounOf(c.key)} 항목 {c.count}개는 남지만, 이 항목과의 연결이 비워져요.</li>
                ))}
                {stage.impact.data.unknown && <li>이 항목에 딸린 다른 데이터가 있을 수 있어요. 그 경우 함께 지워지거나 지우기가 거절될 수 있어요.</li>}
              </ul>
              {stage.impact.data.blocks.length > 0 ? (
                <p className="dash-error" role="alert">
                  {stage.impact.data.blocks.map((b) => `${nounOf(b.key)} 항목 ${b.count}개`).join(', ')}가 이 항목을 쓰고 있어서 지울 수 없어요.
                </p>
              ) : (
                <p style={{ margin: 0, fontWeight: 600 }}>지우면 되돌릴 수 없어요.</p>
              )}
            </>
          )}
          {error && <p className="dash-error" role="alert">{error}</p>}
          <div className="dash-actions">
            <button className="dash-btn dash-primary" autoFocus onClick={() => setStage({ kind: 'view' })} disabled={busy}>
              취소
            </button>
            <button
              className="dash-btn dash-dangerFill"
              onClick={() => run('delete')}
              disabled={busy || stage.impact.state !== 'ok' || !stage.impact.data.exists || stage.impact.data.blocks.length > 0}
            >
              {busy ? '지우는 중이에요…' : '지우기'}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

'use client';

import Link from 'next/link';
import { forwardRef, useState } from 'react';
import { postJson } from './shared';

// The multi-user app card (lib/shared-app.ts): how the creator takes the app's
// owner seat (the owner code, shown only after "코드 보기" and kept only in this
// component's state), "사장님 자리 비우기" to free the seat again, the login
// method (changed alone, no data touched - but accounts made with the old
// method cannot sign in with it any more, and the built login screen still
// uses the old one, so it asks first and then offers the chat with a
// prefilled request) and "데이터 다시 만들기". The changing actions ask first
// inside the page, never with a browser dialog.

export type SharedInfo = {
  shared: true;
  closed: boolean;
  roles: { role: string; label: string; max: number | null; count: number }[];
  members: { active: number; suspended: number; creatorSeat: boolean } | null;
  hasOwnerRole: boolean;
  ownerClaimed: boolean;
  ownerLabel: string;
  login: LoginMethod;
  joinMethod: string;
  pendingDataChanges: number;
};

type LoginMethod = 'none' | 'simple' | 'email' | 'id';
const LOGIN_LABELS: { value: LoginMethod; label: string }[] = [
  { value: 'simple', label: '아이디와 비밀번호 (메일 확인 없음)' },
  { value: 'id', label: '아이디만 (비밀번호 없음, 테스트용)' },
  { value: 'email', label: '이메일과 비밀번호 (메일 확인)' },
  { value: 'none', label: '로그인 없음 (폰마다 계정이 저절로 생겨요)' },
];
const LOGIN_SHORT: Record<LoginMethod, string> = { simple: '아이디와 비밀번호', id: '아이디만', email: '이메일과 비밀번호', none: '로그인 없음' };

/** 이 / 가 after a word, by its last Hangul syllable. */
export function subjectJosa(word: string): string {
  const c = word.trim().slice(-1).charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28 === 0 ? '가' : '이';
  return '이(가)';
}

export const OwnerCard = forwardRef<
  HTMLElement,
  { slug: string; info: SharedInfo; onToast: (m: string) => void; onClaimed: () => void; onInfo: (patch: Partial<SharedInfo>) => void }
>(function OwnerCard({ slug, info, onToast, onClaimed, onInfo }, ref) {
  const [code, setCode] = useState<{ code: string; validUntil: string; noExpiry?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // which change is waiting for its in-page confirmation
  const [asking, setAsking] = useState<null | 'reset' | 'remake' | 'login'>(null);
  const [working, setWorking] = useState<null | 'reset' | 'remake' | 'login'>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [login, setLogin] = useState<LoginMethod>(info.login);
  // the method just changed to: the login screen still has to be remade (one tap to the chat)
  const [changedTo, setChangedTo] = useState<LoginMethod | null>(null);
  const label = info.ownerLabel;

  async function resetSeat() {
    setWorking('reset');
    setToolError(null);
    const res = await postJson<{ ok: boolean }>(`/api/projects/${slug}/owner-reset`, {});
    setWorking(null);
    setAsking(null);
    if (!res.ok) return setToolError(res.message);
    setCode(null);
    onInfo({ ownerClaimed: false });
    onToast(`${label} 자리를 비웠어요. 코드로 다시 정할 수 있어요.`);
  }

  async function saveLogin() {
    setWorking('login');
    setToolError(null);
    const res = await postJson<{ ok: boolean; login: LoginMethod }>(`/api/projects/${slug}/login-method`, { login });
    setWorking(null);
    setAsking(null);
    if (!res.ok) return setToolError(res.message);
    onInfo({ login });
    setChangedTo(login);
    onToast('로그인 방식을 바꿨어요. 이제 앱의 로그인 화면을 새 방식에 맞게 다시 만들어 주세요.');
  }

  async function remake() {
    setWorking('remake');
    setToolError(null);
    const res = await postJson<{ ok: boolean; changed: boolean }>(`/api/projects/${slug}/data-remake`, { confirm: true });
    setWorking(null);
    setAsking(null);
    if (!res.ok) return setToolError(res.message);
    setCode(null);
    onInfo({ ownerClaimed: false, pendingDataChanges: 0 });
    onToast(res.data.changed ? '데이터를 새로 만들었어요. 이제 채팅에서 같은 요청을 한 번 더 보내 주세요.' : '데이터를 새로 만들었어요. 저장된 테스트 데이터는 비었어요.');
  }

  async function reveal() {
    setBusy(true);
    setError(null);
    const res = await postJson<{ shared: boolean; claimed?: boolean; code?: string; validUntil?: string; noExpiry?: boolean }>(`/api/projects/${slug}/owner-code`, {});
    setBusy(false);
    if (!res.ok) return setError(res.message);
    if (res.data.claimed) return onClaimed();
    if (!res.data.code || !res.data.validUntil) return setError('지금은 코드를 만들 수 없어요. 잠시 후 다시 시도해주세요.');
    setCode({ code: res.data.code, validUntil: res.data.validUntil, noExpiry: res.data.noExpiry });
  }

  async function copy() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code.code);
      onToast('코드를 복사했어요.');
    } catch {
      onToast('복사하지 못했어요. 코드를 직접 적어 주세요.');
    }
  }

  const until = code
    ? new Date(code.validUntil).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null;

  return (
    <section className="dash-card" aria-labelledby="owner-h" ref={ref}>
      <div className="dash-cardHead">
        <h2 id="owner-h">{info.hasOwnerRole ? `이 앱의 ${label} 되기` : '여러 사람이 쓰는 앱 설정'}</h2>
      </div>
      <div className="dash-cardBody">
        {info.login === 'id' && info.hasOwnerRole && (
          <p className="dash-error" role="note">
            아이디만 입력하는 방식이라, {label} 아이디를 아는 사람은 누구나 {label} 화면에 들어올 수 있어요. 실제로 쓰기 전에 로그인 방식을 바꿔 주세요.
          </p>
        )}
        {!info.hasOwnerRole ? null : info.ownerClaimed ? (
          <>
            <p className="dash-note">
              이 앱의 {label} 자리는 이미 정해졌어요. {label} 화면은 그 계정으로 앱에 로그인하면 보여요.
            </p>
            {asking === 'reset' ? (
              <div className="dash-confirm" role="group" aria-label={`${label} 자리 비우기 확인`}>
                <p className="dash-note">
                  지금 {label}인 계정은 보통 사용자가 돼요. 저장된 데이터는 그대로예요. 코드로 다른 계정을 다시 {label}로 정할 수 있어요.
                </p>
                <div className="dash-actions">
                  <button className="dash-btn dash-danger" onClick={resetSeat} disabled={working !== null}>
                    {working === 'reset' ? '비우는 중이에요…' : '네, 비울게요'}
                  </button>
                  <button className="dash-btn dash-quiet" onClick={() => setAsking(null)} disabled={working !== null}>
                    그만두기
                  </button>
                </div>
              </div>
            ) : (
              <div className="dash-actions">
                <button className="dash-btn dash-quiet" onClick={() => setAsking('reset')} disabled={working !== null}>
                  {label} 자리 비우기
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <ol className="dash-changes">
              <li>앱을 열고 내 계정으로 가입해요.</li>
              <li>앱의 프로필(설정) 화면에서 ‘{label} 인증’을 눌러요.</li>
              <li>아래 코드를 넣으면 그 계정이 이 앱의 {label}{subjectJosa(label)} 돼요.</li>
            </ol>
            {code ? (
              <>
                <div className="dash-actions">
                  <input className="dash-input dash-code" readOnly value={code.code} aria-label={`${label} 코드`} onFocus={(e) => e.currentTarget.select()} />
                  <button className="dash-btn dash-primary" onClick={copy}>코드 복사</button>
                </div>
                <p className="dash-note">
                  {code.noExpiry ? '이 코드는 기한 없이 쓸 수 있어요 (개발 모드).' : `이 코드는 ${until}까지 쓸 수 있어요.`} 한 계정이 {label}
                  {subjectJosa(label)} 되면 그 뒤로는 이 코드가 통하지 않아요. 다른 사람에게 보내지 마세요.
                </p>
              </>
            ) : (
              <div className="dash-actions">
                <button className="dash-btn dash-primary" onClick={reveal} disabled={busy}>
                  {busy ? '코드를 가져오는 중이에요…' : '코드 보기'}
                </button>
              </div>
            )}
            {error && <p className="dash-error" role="alert">{error}</p>}
          </>
        )}

        <div className="dash-toolBlock">
          <h3 className="dash-subhead">로그인 방식</h3>
          <p className="dash-note">저장된 데이터는 그대로예요. 다만 바꾸면 앱의 로그인 화면도 새 방식에 맞게 다시 만들어야 해요.</p>
          <div className="dash-actions">
            <select
              className="dash-input dash-select"
              value={login}
              onChange={(e) => {
                setLogin(e.target.value as LoginMethod);
                setAsking(null);
              }}
              aria-label="로그인 방식"
              disabled={working !== null}
            >
              {LOGIN_LABELS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {asking !== 'login' && (
              <button className="dash-btn" onClick={() => setAsking('login')} disabled={working !== null || login === info.login}>
                바꾸기
              </button>
            )}
          </div>
          {asking === 'login' && (
            <div className="dash-confirm" role="group" aria-label="로그인 방식 바꾸기 확인">
              <p className="dash-error">
                {info.login === 'none'
                  ? '지금까지 폰마다 저절로 만들어진 계정으로는 더 이상 들어올 수 없어요.'
                  : `지금까지 ‘${LOGIN_SHORT[info.login]}’ 방식으로 가입한 사람은 그 방식으로 다시 로그인할 수 없어요.`}{' '}
                앱의 로그인 화면도 ‘{LOGIN_SHORT[login]}’ 방식에 맞게 다시 만들어야 해요. 바꾼 뒤에 채팅에서 요청할 수 있게 도와드릴게요.
              </p>
              <div className="dash-actions">
                <button className="dash-btn dash-danger" onClick={saveLogin} disabled={working !== null}>
                  {working === 'login' ? '바꾸는 중이에요…' : '네, 바꿀게요'}
                </button>
                <button className="dash-btn dash-quiet" onClick={() => setAsking(null)} disabled={working !== null}>
                  그만두기
                </button>
              </div>
            </div>
          )}
          {changedTo && changedTo === info.login && (
            <div className="dash-confirm" role="status">
              <p className="dash-note">로그인 방식을 ‘{LOGIN_SHORT[changedTo]}’ 방식으로 바꿨어요. 지금 앱의 로그인 화면은 아직 예전 방식이에요.</p>
              <div className="dash-actions">
                <Link
                  className="dash-btn dash-primary"
                  href={`/projects/${slug}?ask=${encodeURIComponent(`로그인 방식을 ‘${LOGIN_SHORT[changedTo]}’ 방식으로 바꿨어요. 앱의 로그인·가입 화면을 새 방식에 맞게 바꿔 주세요.`)}`}
                >
                  채팅에서 로그인 화면 바꾸기
                </Link>
              </div>
            </div>
          )}
        </div>

        <div className="dash-toolBlock">
          <h3 className="dash-subhead">데이터 다시 만들기</h3>
          <p className="dash-note">
            {info.pendingDataChanges > 0
              ? `채팅에서 요청하신 데이터 변경 ${info.pendingDataChanges}건을 넣어서 이 앱의 데이터를 새로 만들어요.`
              : '이 앱의 표와 규칙을 처음 상태로 새로 만들어요.'}{' '}
            다른 앱의 데이터는 건드리지 않아요.
          </p>
          {asking === 'remake' ? (
            <div className="dash-confirm" role="group" aria-label="데이터 다시 만들기 확인">
              <p className="dash-error">지금까지 저장된 테스트 데이터가 지워져요. 가입한 사용자와 {info.hasOwnerRole ? `${label} 자리` : '역할'}도 비워져요.</p>
              <div className="dash-actions">
                <button className="dash-btn dash-dangerFill" onClick={remake} disabled={working !== null}>
                  {working === 'remake' ? '새로 만드는 중이에요… (몇 분 걸릴 수 있어요)' : '네, 지우고 새로 만들게요'}
                </button>
                <button className="dash-btn dash-quiet" onClick={() => setAsking(null)} disabled={working !== null}>
                  그만두기
                </button>
              </div>
            </div>
          ) : (
            <div className="dash-actions">
              <button className="dash-btn dash-danger" onClick={() => setAsking('remake')} disabled={working !== null}>
                데이터 다시 만들기
              </button>
            </div>
          )}
        </div>
        {toolError && <p className="dash-error" role="alert">{toolError}</p>}
      </div>
    </section>
  );
});

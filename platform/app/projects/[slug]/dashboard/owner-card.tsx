'use client';

import { forwardRef, useState } from 'react';
import { postJson } from './shared';

// "이 앱의 사장 되기" for multi-user apps (lib/shared-app.ts): how the creator
// takes the app's owner seat, and the one-time owner code, shown only after
// "코드 보기" and kept only in this component's state.

export type SharedInfo = {
  shared: true;
  closed: boolean;
  roles: { role: string; label: string; max: number | null; count: number }[];
  members: { active: number; suspended: number; creatorSeat: boolean } | null;
  hasOwnerRole: boolean;
  ownerClaimed: boolean;
  ownerLabel: string;
};

/** 이 / 가 after a word, by its last Hangul syllable. */
export function subjectJosa(word: string): string {
  const c = word.trim().slice(-1).charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28 === 0 ? '가' : '이';
  return '이(가)';
}

export const OwnerCard = forwardRef<HTMLElement, { slug: string; info: SharedInfo; onToast: (m: string) => void; onClaimed: () => void }>(function OwnerCard(
  { slug, info, onToast, onClaimed },
  ref
) {
  const [code, setCode] = useState<{ code: string; validUntil: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = info.ownerLabel;

  async function reveal() {
    setBusy(true);
    setError(null);
    const res = await postJson<{ shared: boolean; claimed?: boolean; code?: string; validUntil?: string }>(`/api/projects/${slug}/owner-code`, {});
    setBusy(false);
    if (!res.ok) return setError(res.message);
    if (res.data.claimed) return onClaimed();
    if (!res.data.code || !res.data.validUntil) return setError('지금은 코드를 만들 수 없어요. 잠시 후 다시 시도해주세요.');
    setCode({ code: res.data.code, validUntil: res.data.validUntil });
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
        <h2 id="owner-h">이 앱의 {label} 되기</h2>
      </div>
      <div className="dash-cardBody">
        {info.ownerClaimed ? (
          <p className="dash-note">
            이 앱의 {label} 자리는 이미 정해졌어요. {label} 화면은 그 계정으로 앱에 로그인하면 보여요.
          </p>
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
                  이 코드는 {until}까지 쓸 수 있어요. 한 계정이 {label}{subjectJosa(label)} 되면 그 뒤로는 이 코드가 통하지 않아요. 다른 사람에게 보내지 마세요.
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
      </div>
    </section>
  );
});

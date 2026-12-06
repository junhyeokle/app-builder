'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ACCOUNT_DELETE_CONFIRM_PHRASE } from '@/lib/account';

export function DeleteAccountForm({ email, available }: { email: string; available: boolean }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const confirmed = confirm.trim() === ACCOUNT_DELETE_CONFIRM_PHRASE && password.length > 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!confirmed) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/account', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: confirm.trim(), password }),
      });
      const result = await res.json().catch(() => null);
      if (!res.ok) {
        setError(result?.error ?? '계정을 삭제하지 못했어요. 잠시 후 다시 시도해주세요.');
        setSubmitting(false);
        return;
      }
      // replace: the account page of a deleted account should not be in
      // the back history. The server already cleared the session cookies.
      router.replace('/login');
      router.refresh();
    } catch {
      setError('서버와 연결이 끊겼어요. 잠시 후 다시 시도해주세요.');
      setSubmitting(false);
    }
  }

  return (
    <div
      className="relative flex min-h-screen items-center justify-center overflow-hidden px-4"
      style={{ background: 'var(--background)' }}
    >
      <div
        className="pointer-events-none absolute -top-40 left-1/2 h-96 w-[48rem] -translate-x-1/2 rounded-full opacity-30 blur-3xl"
        style={{ background: 'linear-gradient(135deg, var(--primary), transparent 70%)' }}
      />

      <form
        onSubmit={handleSubmit}
        className="relative w-full max-w-sm space-y-5 rounded-2xl border p-8 shadow-xl backdrop-blur-sm"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <div className="brand-mark">A</div>
            <h1 className="text-lg font-semibold">계정 설정</h1>
          </div>
          {email && (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              {email}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <h2 className="text-sm font-semibold">계정 삭제</h2>
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
            계정을 삭제하면 만든 프로젝트와 대화, 생성된 앱 파일이 모두 지워지고 되돌릴 수 없어요. 진행 중인 작업은
            중단돼요.
          </p>
        </div>

        {available ? (
          <>
            <label className="block space-y-1.5">
              <span className="text-sm" style={{ color: 'var(--text-muted)' }}>
                확인을 위해 <strong>{ACCOUNT_DELETE_CONFIRM_PHRASE}</strong>를 입력해주세요.
              </span>
              <input
                type="text"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder={ACCOUNT_DELETE_CONFIRM_PHRASE}
                autoComplete="off"
                className="w-full rounded-lg border px-3.5 py-2.5 text-sm outline-none transition focus:ring-2"
                style={{ borderColor: 'var(--border)', background: 'var(--surface-muted)' }}
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-sm" style={{ color: 'var(--text-muted)' }}>
                현재 비밀번호
              </span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                className="w-full rounded-lg border px-3.5 py-2.5 text-sm outline-none transition focus:ring-2"
                style={{ borderColor: 'var(--border)', background: 'var(--surface-muted)' }}
              />
            </label>

            {error && (
              <p
                className="rounded-lg px-3 py-2 text-sm"
                style={{ background: 'var(--accent-red-bg)', color: 'var(--accent-red)' }}
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={!confirmed || submitting}
              className="w-full rounded-lg py-2.5 text-sm font-medium transition disabled:opacity-50"
              style={{ background: 'var(--accent-red)', color: '#fff' }}
            >
              {submitting ? '삭제하는 중... (최대 1분)' : '계정 영구 삭제'}
            </button>
          </>
        ) : (
          <p
            className="rounded-lg px-3 py-2 text-sm"
            style={{ background: 'var(--accent-red-bg)', color: 'var(--accent-red)' }}
          >
            지금은 계정 삭제를 할 수 없어요. 관리자에게 문의해주세요.
          </p>
        )}

        <Link
          href="/"
          className="block w-full text-center text-sm transition hover:opacity-80"
          style={{ color: 'var(--text-muted)' }}
        >
          돌아가기
        </Link>
      </form>
    </div>
  );
}

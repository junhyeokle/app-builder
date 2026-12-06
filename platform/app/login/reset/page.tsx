'use client';

import Link from 'next/link';
import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { translateAuthError } from '@/lib/auth-messages';

// Step 1 of password reset: send the recovery e-mail. Under /login so the
// middleware lets signed-out visitors reach it.
//
// The link in the e-mail returns to /login/update-password with a one-time
// code. The browser client uses the PKCE flow, so the code can only be
// exchanged in the browser that made this request (the verifier is stored
// in its cookies).
export default function ResetPasswordPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    const supabase = createClient();
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/login/update-password`,
    });
    setSubmitting(false);

    if (resetError) {
      setError(
        resetError.status === 429
          ? '요청이 너무 많아요. 잠시 후 다시 시도해주세요.'
          : translateAuthError(resetError.message)
      );
      return;
    }
    // The same answer whether or not the address has an account, so this
    // form cannot be used to find out who is registered.
    setNotice(
      '입력한 이메일로 가입된 계정이 있다면 비밀번호 재설정 메일을 보냈어요. 이 브라우저에서 메일의 링크를 열어주세요.'
    );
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
            <h1 className="text-lg font-semibold">비밀번호 재설정</h1>
          </div>
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
            가입한 이메일을 입력하면 재설정 링크를 보내드려요.
          </p>
        </div>

        <input
          type="email"
          placeholder="이메일"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          className="w-full rounded-lg border px-3.5 py-2.5 text-sm outline-none transition focus:ring-2"
          style={{ borderColor: 'var(--border)', background: 'var(--surface-muted)' }}
        />

        {error && (
          <p className="rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--accent-red-bg)', color: 'var(--accent-red)' }}>
            {error}
          </p>
        )}
        {notice && (
          <p className="rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--accent-green-bg)', color: 'var(--accent-green)' }}>
            {notice}
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-lg py-2.5 text-sm font-medium transition disabled:opacity-50"
          style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
        >
          {submitting ? '처리 중...' : '재설정 메일 보내기'}
        </button>

        <Link
          href="/login"
          className="block w-full text-center text-sm transition hover:opacity-80"
          style={{ color: 'var(--text-muted)' }}
        >
          로그인으로 돌아가기
        </Link>
      </form>
    </div>
  );
}

'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { translateAuthError } from '@/lib/auth-messages';

// Step 2 of password reset: the recovery e-mail's link lands here with a
// ?code=... parameter. The browser client exchanges it for a session on its
// own while initialising (detectSessionInUrl, PKCE flow) and then emits
// PASSWORD_RECOVERY. Only that event unlocks the form: any other session
// (someone simply signed in) must not be able to change the password without
// the current one.
export default function UpdatePasswordPage() {
  const router = useRouter();
  const [linkState, setLinkState] = useState<'checking' | 'valid' | 'invalid'>('checking');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    const { data: subscription } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') setLinkState('valid');
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    // getSession() waits for initialisation, i.e. for the code exchange. The
    // client queues PASSWORD_RECOVERY with setTimeout(0) during that, so a
    // timer queued after it resolves runs after the event has been delivered.
    supabase.auth.getSession().then(() => {
      timer = setTimeout(() => setLinkState((s) => (s === 'checking' ? 'invalid' : s)), 0);
    });
    return () => {
      subscription.subscription.unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError('두 비밀번호가 서로 달라요.');
      return;
    }
    setSubmitting(true);
    const { error: updateError } = await createClient().auth.updateUser({ password });
    setSubmitting(false);
    if (updateError) {
      setError(translateAuthError(updateError.message));
      return;
    }
    router.push('/');
    router.refresh();
  }

  const inputClass = 'w-full rounded-lg border px-3.5 py-2.5 text-sm outline-none transition focus:ring-2';
  const inputStyle = { borderColor: 'var(--border)', background: 'var(--surface-muted)' };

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
            <h1 className="text-lg font-semibold">새 비밀번호 설정</h1>
          </div>
        </div>

        {linkState === 'checking' && (
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
            링크를 확인하고 있어요...
          </p>
        )}

        {linkState === 'invalid' && (
          <>
            <p className="rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--accent-red-bg)', color: 'var(--accent-red)' }}>
              비밀번호 재설정 메일의 링크로 들어와야 바꿀 수 있어요. 링크가 만료됐거나 이미 사용됐을 수도 있고, 재설정을 요청한 브라우저에서 열었는지도 확인해주세요.
            </p>
            <Link
              href="/login/reset"
              className="block w-full text-center text-sm transition hover:opacity-80"
              style={{ color: 'var(--text-muted)' }}
            >
              재설정 메일 다시 받기
            </Link>
          </>
        )}

        {linkState === 'valid' && (
          <>
            <div className="space-y-3">
              <input
                type="password"
                placeholder="새 비밀번호"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="new-password"
                className={inputClass}
                style={inputStyle}
              />
              <input
                type="password"
                placeholder="새 비밀번호 확인"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
                autoComplete="new-password"
                className={inputClass}
                style={inputStyle}
              />
            </div>

            {error && (
              <p className="rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--accent-red-bg)', color: 'var(--accent-red)' }}>
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg py-2.5 text-sm font-medium transition disabled:opacity-50"
              style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
            >
              {submitting ? '처리 중...' : '비밀번호 변경'}
            </button>
          </>
        )}
      </form>
    </div>
  );
}

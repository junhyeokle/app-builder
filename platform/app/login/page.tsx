'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { translateAuthError } from '@/lib/auth-messages';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'signIn' | 'signUp'>('signIn');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    const supabase = createClient();
    const result =
      mode === 'signIn'
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password });
    setSubmitting(false);

    if (result.error) {
      setError(translateAuthError(result.error.message));
      return;
    }

    if (mode === 'signUp' && !result.data.session) {
      // Email confirmation is required - there's no active session yet, so
      // redirecting to /projects would just bounce back to /login looking
      // like nothing happened (see PROBLEM.md #1).
      setNotice('인증 이메일을 보냈습니다. 메일함에서 인증 후 로그인해주세요. (이미 가입된 이메일이어도 같은 안내가 나옵니다.)');
      setPassword('');
      setMode('signIn');
      return;
    }

    router.push('/projects');
    router.refresh();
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
            <h1 className="text-lg font-semibold">App Builder</h1>
          </div>
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
            {mode === 'signIn' ? '다시 만나서 반가워요 — 계속 만들어볼까요?' : '대화만으로 앱을 만들어보세요'}
          </p>
        </div>

        <div className="space-y-3">
          <input
            type="email"
            placeholder="이메일"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="w-full rounded-lg border px-3.5 py-2.5 text-sm outline-none transition focus:ring-2"
            style={{ borderColor: 'var(--border)', background: 'var(--surface-muted)' }}
          />
          <input
            type="password"
            placeholder="비밀번호"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="w-full rounded-lg border px-3.5 py-2.5 text-sm outline-none transition focus:ring-2"
            style={{ borderColor: 'var(--border)', background: 'var(--surface-muted)' }}
          />
        </div>

        {mode === 'signIn' && (
          <Link
            href="/login/reset"
            className="block text-right text-xs transition hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
          >
            비밀번호를 잊으셨나요?
          </Link>
        )}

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
          {submitting ? '처리 중...' : mode === 'signIn' ? '로그인' : '가입하기'}
        </button>

        <button
          type="button"
          onClick={() => {
            setMode(mode === 'signIn' ? 'signUp' : 'signIn');
            setError(null);
            setNotice(null);
          }}
          className="w-full text-center text-sm transition hover:opacity-80"
          style={{ color: 'var(--text-muted)' }}
        >
          {mode === 'signIn' ? '계정이 없으신가요? 가입하기' : '이미 계정이 있으신가요? 로그인'}
        </button>
      </form>
    </div>
  );
}

'use client';

import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

export function LogoutButton() {
  const router = useRouter();

  async function handleClick() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  }

  return (
    <button onClick={handleClick} className="text-sm transition hover:opacity-80" style={{ color: 'var(--text-muted)' }}>
      로그아웃
    </button>
  );
}

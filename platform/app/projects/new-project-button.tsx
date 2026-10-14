'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function NewProjectButton() {
  const router = useRouter();
  const [creating, setCreating] = useState(false);

  async function createProject(mode: 'template' | 'freeform') {
    const name = window.prompt('프로젝트 이름을 입력해주세요 (나중에 바꿀 수 없어요)');
    if (name === null) return; // user cancelled

    setCreating(true);
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim() || undefined, mode }),
    });
    const project = await res.json();
    setCreating(false);
    if (project.slug) router.push(`/projects/${project.slug}`);
  }

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={() => createProject('template')}
        disabled={creating}
        className="rounded-lg px-4 py-2 text-sm font-medium shadow-sm transition disabled:opacity-50"
        style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
      >
        {creating ? '생성 중...' : '+ 새 프로젝트'}
      </button>
      <button
        onClick={() => createProject('freeform')}
        disabled={creating}
        className="rounded-lg border px-3 py-2 text-xs font-medium transition disabled:opacity-50"
        style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
        title="템플릿 없이 AI가 전체 구조를 자유롭게 설계합니다. 실패할 수도 있어요."
      >
        ✦ 프리폼 (실험적)
      </button>
    </div>
  );
}

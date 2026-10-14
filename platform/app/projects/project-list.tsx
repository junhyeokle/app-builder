'use client';

import Link from 'next/link';
import { useState } from 'react';
import { statusInfo, TONE_STYLE } from '@/lib/status-labels';

type Project = { id: string; slug: string; app_name: string | null; status: string; mode: string };

export function ProjectList({ initialProjects }: { initialProjects: Project[] }) {
  const [projects, setProjects] = useState(initialProjects);

  async function handleDelete(e: React.MouseEvent, slug: string) {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm('이 프로젝트를 삭제할까요? 생성된 결과물도 함께 삭제됩니다.')) return;

    await fetch(`/api/projects/${slug}`, { method: 'DELETE' });
    setProjects((ps) => ps.filter((p) => p.slug !== slug));
  }

  if (projects.length === 0) {
    return (
      <div
        className="flex flex-col items-center gap-2 rounded-2xl border px-6 py-16 text-center"
        style={{ borderColor: 'var(--border)', borderStyle: 'dashed' }}
      >
        <div className="text-2xl">✦</div>
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
          아직 프로젝트가 없습니다. &quot;새 프로젝트&quot;로 첫 앱을 만들어보세요.
        </p>
      </div>
    );
  }

  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {projects.map((p) => {
        const info = statusInfo(p.status);
        const tone = TONE_STYLE[info.tone];
        return (
          <li key={p.id} className="group relative">
            <Link
              href={`/projects/${p.slug}`}
              className="block rounded-2xl border p-5 pr-16 shadow-sm transition hover:shadow-md"
              style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="mb-2 flex items-center gap-1.5 truncate font-medium">
                {p.app_name || p.slug}
                {p.mode === 'freeform' && (
                  <span className="shrink-0 text-[10px] font-normal" style={{ color: 'var(--primary)' }}>
                    ✦ 프리폼
                  </span>
                )}
              </div>
              <span
                className="inline-block rounded-full px-2.5 py-1 text-xs font-medium"
                style={{ background: tone.bg, color: tone.color }}
              >
                {info.label}
              </span>
            </Link>
            <button
              onClick={(e) => handleDelete(e, p.slug)}
              className="absolute top-4 right-4 text-xs opacity-0 transition group-hover:opacity-100"
              style={{ color: 'var(--accent-red)' }}
            >
              삭제
            </button>
          </li>
        );
      })}
    </ul>
  );
}

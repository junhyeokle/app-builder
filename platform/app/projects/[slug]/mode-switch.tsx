'use client';

import Link from 'next/link';
import { confirmLeave } from './leave-guard';
import './mode-switch.css';

// "만들기 | 대시보드": the two views of one app (workspace and dashboard).
export function ModeSwitch({ slug, current }: { slug: string; current: 'build' | 'dashboard' }) {
  const items = [
    { key: 'build', label: '만들기', href: `/projects/${slug}` },
    { key: 'dashboard', label: '대시보드', href: `/projects/${slug}/dashboard` },
  ] as const;
  return (
    <nav className={'ms-switch'} aria-label="화면 전환">
      {items.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          className={'ms-item'}
          aria-current={current === item.key ? 'page' : undefined}
          onClick={(e) => {
            if (current === item.key || !confirmLeave()) e.preventDefault();
          }}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

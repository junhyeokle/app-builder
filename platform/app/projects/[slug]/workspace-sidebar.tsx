'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Icon } from './icons';
import { confirmLeave } from './leave-guard';

export type SidebarProject = {
  slug: string;
  app_name: string | null;
  status: string;
  mode: string;
};

// Menu styling lives here rather than in globals.css. Turbopack repeatedly
// served a stale globals.css in dev (its chunk URL never changes, so the
// browser keeps reusing the cached copy), and a menu whose CSS did not arrive
// renders as unstyled text on the page background with its icons stacked
// above their labels. Inline styles ship with the component and cannot go
// stale.
const MENU_STYLE: React.CSSProperties = {
  position: 'fixed',
  zIndex: 30,
  display: 'flex',
  flexDirection: 'column',
  minWidth: 184,
  padding: 6,
  border: '1px solid #e6e4e0',
  borderRadius: 14,
  background: '#fff',
  boxShadow: '0 12px 32px rgba(36,34,29,0.16), 0 2px 6px rgba(36,34,29,0.06)',
};

const MENU_ITEM_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 11,
  height: 38,
  padding: '0 11px',
  border: 0,
  borderRadius: 9,
  color: '#33343a',
  background: 'transparent',
  fontSize: 13.5,
  textAlign: 'left',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
};

const MENU_DIVIDER_STYLE: React.CSSProperties = {
  height: 1,
  margin: '5px 7px',
  background: '#ebe9e5',
  flex: '0 0 auto',
};

function MenuItem({
  icon,
  label,
  danger,
  onClick,
}: {
  icon: 'pencil' | 'trash' | 'logout' | 'grid';
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  const [hover, setHover] = useState(false);
  return (
    <button
      role="menuitem"
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        ...MENU_ITEM_STYLE,
        color: danger ? '#cc3f3f' : MENU_ITEM_STYLE.color,
        background: hover ? (danger ? '#fbeeed' : '#f1efec') : 'transparent',
      }}
    >
      <span style={{ display: 'flex', flex: '0 0 auto', color: danger ? '#cc3f3f' : '#6f7076' }}>
        <Icon name={icon} size={16} />
      </span>
      {label}
    </button>
  );
}

// The sidebar's project chip colour is the project's status, not decoration -
// the mockup's per-project colours had no meaning, and status is the one
// thing worth knowing about a project you are not currently looking at.
function dotClass(status: string) {
  if (status === 'ready' || status === 'ready_with_apk') return 'is-ready';
  if (status === 'failed' || status === 'apk_failed') return 'is-failed';
  if (status === 'building_apk') return 'is-busy';
  return 'is-chatting';
}

/**
 * V0.3: the project list lives INSIDE the workspace, and is now the ONLY
 * project navigation there is.
 *
 * Previously the only way between projects was a separate /projects index
 * page, which also carried project deletion and logout. That page is gone
 * (see app/page.tsx), so everything it owned moved here.
 *
 * "+ 새 프로젝트" navigates to "/" rather than POSTing: "/" hands back an
 * existing blank project when there is one, so clicking it repeatedly cannot
 * pile up empty rows. The create itself lives there, in one place.
 */
export function WorkspaceSidebar({
  collapsed,
  onToggle,
  projects,
  currentSlug,
  accountLabel,
  onRenamed,
}: {
  collapsed: boolean;
  onToggle: () => void;
  projects: SidebarProject[];
  currentSlug: string;
  accountLabel: string;
  onRenamed: (slug: string, name: string) => void;
}) {
  const router = useRouter();
  // Local overlay on the server-rendered list, so a rename or a delete shows
  // immediately instead of after a round trip.
  const [names, setNames] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<string[]>([]);
  const [busySlug, setBusySlug] = useState<string | null>(null);
  // Which row's "⋯" menu is open, and which row is being renamed in place.
  // The menu carries viewport coordinates because it is positioned `fixed` -
  // see .row-menu in globals.css for why it cannot be absolute.
  const [menu, setMenu] = useState<{ slug: string; top: number; left: number } | null>(null);
  const [accountMenu, setAccountMenu] = useState<{ top: number; left: number } | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [editSlug, setEditSlug] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!accountMenu) return;
    const close = () => setAccountMenu(null);
    function onDown(e: MouseEvent) {
      if (!accountRef.current?.contains(e.target as Node)) close();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') close();
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [accountMenu]);

  // A menu that only closes via its own items is a menu you get stuck in.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    function onDown(e: MouseEvent) {
      if (!listRef.current?.contains(e.target as Node)) close();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') close();
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    // The menu's coordinates were measured once, so anything that moves the
    // button out from under it (scrolling the list, resizing the window)
    // has to dismiss it rather than leave it floating somewhere wrong.
    listRef.current?.addEventListener('scroll', close);
    window.addEventListener('resize', close);
    const list = listRef.current;
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      list?.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  async function handleDelete(slug: string, name: string) {
    setMenu(null);
    if (!confirm(`"${name}"을(를) 삭제할까요? 생성된 앱도 함께 삭제되고 되돌릴 수 없습니다.`)) return;

    setBusySlug(slug);
    try {
      const res = await fetch(`/api/projects/${slug}`, { method: 'DELETE' });
      if (!res.ok) {
        // The route answers with a short Korean reason (e.g. 409 while the
        // project is still being worked on); anything else gets the generic text.
        const body = await res.json().catch(() => null);
        const reason = typeof body?.error === 'string' && body.error ? body.error : null;
        alert(reason ?? '삭제하지 못했어요. 잠시 후 다시 시도해주세요.');
        return;
      }
      // Deleting the project you are looking at leaves nothing to render, so
      // go back to the start screen; otherwise just drop it from the list.
      if (slug === currentSlug) router.push('/');
      else setRemoved((r) => [...r, slug]);
    } finally {
      setBusySlug(null);
    }
  }

  async function commitRename(slug: string) {
    const name = draft.trim();
    setEditSlug(null);
    if (!name || name === (names[slug] ?? projects.find((p) => p.slug === slug)?.app_name)) return;

    setBusySlug(slug);
    try {
      const res = await fetch(`/api/projects/${slug}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_name: name }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || '이름을 바꾸지 못했어요.');
        return;
      }
      setNames((n) => ({ ...n, [slug]: data.app_name }));
      // The topbar shows the open project's name too, so tell the workspace.
      if (slug === currentSlug) onRenamed(slug, data.app_name);
    } finally {
      setBusySlug(null);
    }
  }

  async function handleLogout() {
    if (!confirmLeave()) return;
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  }

  const visible = projects
    .filter((p) => !removed.includes(p.slug))
    .map((p) => ({ ...p, app_name: names[p.slug] ?? p.app_name }));
  const initial = accountLabel.trim().charAt(0).toUpperCase() || '나';

  if (collapsed) {
    return (
      <aside className="sidebar rail" aria-label="접힌 프로젝트 메뉴">
        <Link href="/" className="brand-mark" aria-label="App Builder 시작 화면">
          A
        </Link>
        <Link href="/" className="rail-button primary-rail" aria-label="새 프로젝트">
          <Icon name="plus" />
        </Link>
        <div className="rail-rule" />
        {visible.slice(0, 7).map((p) => (
          <Link
            key={p.slug}
            href={`/projects/${p.slug}`}
            className={`rail-project ${p.slug === currentSlug ? 'selected' : ''}`}
            aria-label={p.app_name || '새 프로젝트'}
            title={p.app_name || '새 프로젝트'}
          >
            <Icon name="album" />
          </Link>
        ))}
        <div className="rail-spacer" />
        <div className="rail-avatar" title={accountLabel}>
          {initial}
        </div>
        <button className="rail-button" aria-label="사이드바 펼치기" onClick={onToggle}>
          <Icon name="collapse" />
        </button>
      </aside>
    );
  }

  return (
    <aside className="sidebar" aria-label="프로젝트 메뉴">
      <div className="sidebar-brand">
        <Link href="/" className="brand-mark" aria-label="App Builder 시작 화면">
          A
        </Link>
        <span>App Builder</span>
        <button className="icon-button collapse-button" aria-label="사이드바 접기" onClick={onToggle}>
          <Icon name="collapse" />
        </button>
      </div>

      <Link href="/" className="new-project">
        <Icon name="plus" size={17} />
        새 프로젝트
      </Link>

      <div className="project-section">
        <p className="section-label">내 프로젝트</p>
        <nav className="project-list" ref={listRef}>
          {visible.map((p) => {
            const name = p.app_name || '새 프로젝트';

            if (editSlug === p.slug) {
              return (
                <div className="project-row editing" key={p.slug}>
                  <span className={`project-dot ${dotClass(p.status)}`} />
                  <input
                    className="project-rename"
                    value={draft}
                    autoFocus
                    maxLength={60}
                    aria-label="프로젝트 이름"
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => commitRename(p.slug)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitRename(p.slug);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setEditSlug(null);
                      }
                    }}
                  />
                </div>
              );
            }

            return (
              // Row wrapper rather than a button inside the link: an
              // interactive element nested in an anchor is invalid HTML and
              // the click target behaviour that follows from it is undefined.
              // The row's layout and the "⋯" visibility are driven from here
              // rather than from globals.css. Turbopack repeatedly served a
              // stale globals.css in dev (its chunk URL never changes, so the
              // browser reuses the cached copy), and when it did, the row lost
              // `display: flex` and the always-visible button dropped onto its
              // own line below the project name. Inline layout + a hover state
              // cannot go stale: they ship with the component.
              <div
                key={p.slug}
                className={`project-row ${p.slug === currentSlug ? 'selected' : ''} ${
                  menu?.slug === p.slug ? 'menu-open' : ''
                }`}
                style={{ display: 'flex', alignItems: 'center', position: 'relative' }}
                onMouseEnter={() => setHovered(p.slug)}
                onMouseLeave={() => setHovered(null)}
              >
                <Link
                  href={`/projects/${p.slug}`}
                  className="project-item"
                  style={{ display: 'flex', alignItems: 'center', flex: 1, minWidth: 0 }}
                >
                  <span className={`project-dot ${dotClass(p.status)}`} />
                  <span>{name}</span>
                </Link>
                {(hovered === p.slug || menu?.slug === p.slug) && (
                  <button
                    className="row-menu-button"
                    style={{ opacity: 1 }}
                    aria-label={`${name} 메뉴`}
                    aria-haspopup="menu"
                    aria-expanded={menu?.slug === p.slug}
                    disabled={busySlug === p.slug}
                    onClick={(e) => {
                      if (menu?.slug === p.slug) {
                        setMenu(null);
                        return;
                      }
                      const r = e.currentTarget.getBoundingClientRect();
                      // Right-aligned to the button, clamped so the menu never
                      // starts off the left of the viewport.
                      setMenu({ slug: p.slug, top: r.bottom + 6, left: Math.max(8, r.right - 184) });
                    }}
                  >
                    <Icon name="more" size={16} />
                  </button>
                )}

                {menu?.slug === p.slug && (
                  <div role="menu" style={{ ...MENU_STYLE, top: menu.top, left: menu.left }}>
                    <MenuItem
                      icon="pencil"
                      label="이름 변경"
                      onClick={() => {
                        setMenu(null);
                        setDraft(p.app_name ?? '');
                        setEditSlug(p.slug);
                      }}
                    />
                    <div style={MENU_DIVIDER_STYLE} />
                    <MenuItem icon="trash" label="삭제" danger onClick={() => handleDelete(p.slug, name)} />
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {/* avatar + name + "⋯", exactly the mockup's account block. Logout was
          a bare button sitting next to the name here, which the mockup does
          not have; it lives behind this menu instead. */}
      <div className="account" ref={accountRef}>
        <div className="avatar">{initial}</div>
        <div className="account-copy">
          <strong>{accountLabel}</strong>
          <span>개인 워크스페이스</span>
        </div>
        <button
          className="account-menu-button"
          aria-label="계정 메뉴"
          aria-haspopup="menu"
          aria-expanded={accountMenu !== null}
          onClick={(e) => {
            if (accountMenu) {
              setAccountMenu(null);
              return;
            }
            const r = e.currentTarget.getBoundingClientRect();
            // Menu height (two 38px items + 6px padding + 1px border, each
            // side) above the button.
            setAccountMenu({ top: r.top - 90, left: Math.max(8, r.right - 184) });
          }}
        >
          <Icon name="more" size={18} />
        </button>
        {accountMenu && (
          <div role="menu" style={{ ...MENU_STYLE, top: accountMenu.top, left: accountMenu.left }}>
            <MenuItem icon="grid" label="계정 설정" onClick={() => confirmLeave() && router.push('/account')} />
            <MenuItem icon="logout" label="로그아웃" onClick={handleLogout} />
          </div>
        )}
      </div>
    </aside>
  );
}

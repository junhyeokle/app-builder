'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Icon } from './icons';
import { confirmLeave } from './leave-guard';
import { displayName, PROJECT_LIST_COLUMNS, PROJECT_PAGE_SIZE, type ListCursor } from './project-list';

export type SidebarProject = {
  slug: string;
  app_name: string | null;
  status: string;
  mode: string;
  /** Text of the first message, for naming a project that has no name. */
  first_request?: string | null;
  created_at?: string;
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
  outline: 'none',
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
  const [focus, setFocus] = useState(false);
  return (
    <button
      role="menuitem"
      // Focus moves between items with the arrow keys, not Tab.
      tabIndex={-1}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      style={{
        ...MENU_ITEM_STYLE,
        color: danger ? '#cc3f3f' : MENU_ITEM_STYLE.color,
        background: hover || focus ? (danger ? '#fbeeed' : '#f1efec') : 'transparent',
        outline: focus ? '2px solid rgba(77,70,216,.55)' : 'none',
        outlineOffset: -2,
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
  moreAfter,
}: {
  collapsed: boolean;
  onToggle: () => void;
  projects: SidebarProject[];
  currentSlug: string;
  accountLabel: string;
  onRenamed: (slug: string, name: string) => void;
  /** Where "더 보기" continues after `projects`, or null when there are no older ones. */
  moreAfter: ListCursor | null;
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
  // Older pages fetched with "더 보기", the filter text, and the menu focus
  // bookkeeping: `triggerRef` is the button the open menu came from (focus
  // goes back there when it closes), `menuRef` the open menu itself.
  const [older, setOlder] = useState<SidebarProject[]>([]);
  // Cursor after the last older page fetched (null: reached the end). While
  // undefined, the server's `moreAfter` applies. Keyset, not offset, so a
  // delete or a project created elsewhere cannot make a page skip or repeat.
  const [olderCursor, setOlderCursor] = useState<ListCursor | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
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
      if (e.key === 'Escape') {
        close();
        triggerRef.current?.focus();
      }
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

  // Opening a menu moves focus into it (first item), so a keyboard or screen
  // reader user lands in it instead of staying on the button.
  // Keyed on which menu is open, so going straight from one row's menu to
  // another's moves focus too. Only a keyboard open (trigger shows a focus
  // ring) highlights the first item; a mouse or touch open focuses the menu
  // itself, so arrow keys still work without a highlighted item.
  const openKey = menu ? `row:${menu.slug}` : accountMenu ? 'account' : null;
  useEffect(() => {
    if (!openKey) return;
    if (triggerRef.current?.matches(':focus-visible')) {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    } else {
      menuRef.current?.focus();
    }
  }, [openKey]);

  function onMenuKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (e.key === 'Tab') {
      setMenu(null);
      setAccountMenu(null);
      return;
    }
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = (at + 1) % items.length;
    else if (e.key === 'ArrowUp') next = (at - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    items[next].focus();
  }

  // Same signed-in browser session the page used, so row-level security
  // scopes this to the user's own projects too.
  async function loadMore() {
    setLoadingMore(true);
    try {
      const after = olderCursor === undefined ? moreAfter : olderCursor;
      if (!after) return;
      // Older than the cursor row; rows sharing its timestamp are split by slug.
      const { data, error } = await createClient()
        .from('platform_projects')
        .select(PROJECT_LIST_COLUMNS)
        .or(`created_at.lt."${after.created_at}",and(created_at.eq."${after.created_at}",slug.lt."${after.slug}")`)
        .order('created_at', { ascending: false })
        .order('slug', { ascending: false })
        .limit(PROJECT_PAGE_SIZE + 1);
      if (error || !data) {
        alert('이전 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해주세요.');
        return;
      }
      const page = data.slice(0, PROJECT_PAGE_SIZE) as unknown as (SidebarProject & { created_at: string })[];
      const last = page[page.length - 1];
      setOlder((o) => [...o, ...page.filter((p) => p.app_name || p.first_request)]);
      setOlderCursor(data.length > PROJECT_PAGE_SIZE && last ? { created_at: last.created_at, slug: last.slug } : null);
    } finally {
      setLoadingMore(false);
    }
  }

  // A menu that only closes via its own items is a menu you get stuck in.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    function onDown(e: MouseEvent) {
      if (!listRef.current?.contains(e.target as Node)) close();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        close();
        triggerRef.current?.focus();
      }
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
    const shown = visible.find((p) => p.slug === slug);
    if (!name || name === shown?.app_name || name === shown?.name || name === displayName(shown?.app_name ?? null, shown?.first_request, true)) return;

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

  // `name` is what is shown: the given name, or one made from the first request.
  const seen = new Set<string>();
  const visible = [...projects, ...older]
    .filter((p) => !seen.has(p.slug) && !!seen.add(p.slug))
    .filter((p) => !removed.includes(p.slug))
    .map((p) => {
      const app_name = names[p.slug] ?? p.app_name;
      return { ...p, app_name, name: displayName(app_name, p.first_request) };
    });
  const moreAvailable = (olderCursor === undefined ? moreAfter : olderCursor) !== null;
  const q = query.trim().toLowerCase();
  const shownList = q ? visible.filter((p) => p.name.toLowerCase().includes(q)) : visible;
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
            aria-label={p.name}
            title={p.name}
          >
            <Icon name="album" />
          </Link>
        ))}
        <div className="rail-spacer" />
        <div ref={accountRef} style={{ display: 'contents' }}>
          <button
            className="rail-avatar"
            title={accountLabel}
            aria-label="계정 메뉴"
            aria-haspopup="menu"
            aria-expanded={accountMenu !== null}
            onClick={(e) => {
              if (accountMenu) {
                setAccountMenu(null);
                return;
              }
              triggerRef.current = e.currentTarget;
              const r = e.currentTarget.getBoundingClientRect();
              // To the right of the narrow rail, bottom edge level with the avatar.
              setAccountMenu({ top: Math.max(8, r.bottom - 90), left: r.right + 8 });
            }}
          >
            {initial}
          </button>
          {accountMenu && (
            <div
              ref={menuRef}
              role="menu"
              tabIndex={-1}
              aria-label="계정 메뉴"
              onKeyDown={onMenuKeyDown}
              style={{ ...MENU_STYLE, top: accountMenu.top, left: accountMenu.left }}
            >
              <MenuItem icon="grid" label="계정 설정" onClick={() => confirmLeave() && router.push('/account')} />
              <MenuItem icon="logout" label="로그아웃" onClick={handleLogout} />
            </div>
          )}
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
        <p className="section-label">내 프로젝트{!moreAvailable && visible.length > 0 ? ` · ${visible.length}개` : ''}</p>
        {visible.length >= 10 && (
          <div className="proj-search">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="프로젝트 찾기"
              aria-label="프로젝트 찾기"
            />
          </div>
        )}
        <nav className="project-list" ref={listRef}>
          {shownList.map((p) => {
            const name = p.name;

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
              >
                <Link
                  href={`/projects/${p.slug}`}
                  className="project-item"
                  style={{ display: 'flex', alignItems: 'center', flex: 1, minWidth: 0 }}
                >
                  <span className={`project-dot ${dotClass(p.status)}`} />
                  <span>{name}</span>
                </Link>
                <button
                  className="row-menu-button"
                  aria-label={`${name} 메뉴`}
                  aria-haspopup="menu"
                  aria-expanded={menu?.slug === p.slug}
                  disabled={busySlug === p.slug}
                  onClick={(e) => {
                    if (menu?.slug === p.slug) {
                      setMenu(null);
                      return;
                    }
                    triggerRef.current = e.currentTarget;
                    const r = e.currentTarget.getBoundingClientRect();
                    // Right-aligned to the button, clamped so the menu never
                    // starts off the left of the viewport.
                    setMenu({ slug: p.slug, top: r.bottom + 6, left: Math.max(8, r.right - 184) });
                  }}
                >
                  <Icon name="more" size={16} />
                </button>

                {menu?.slug === p.slug && (
                  <div
                    ref={menuRef}
                    role="menu"
                    tabIndex={-1}
                    aria-label={`${name} 메뉴`}
                    onKeyDown={onMenuKeyDown}
                    style={{ ...MENU_STYLE, top: menu.top, left: menu.left }}
                  >
                    <MenuItem
                      icon="grid"
                      label="대시보드"
                      onClick={() => {
                        setMenu(null);
                        if (confirmLeave()) router.push(`/projects/${p.slug}/dashboard`);
                      }}
                    />
                    <MenuItem
                      icon="pencil"
                      label="이름 변경"
                      onClick={() => {
                        setMenu(null);
                        setDraft(displayName(p.app_name, p.first_request, true));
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
          {q && (
            <p className="list-note" role="status">
              {shownList.length === 0
                ? moreAvailable
                  ? '불러온 프로젝트 중에는 없어요. "더 보기"로 이전 프로젝트를 불러와 보세요.'
                  : '찾는 프로젝트가 없어요.'
                : moreAvailable
                ? `불러온 프로젝트 중 ${shownList.length}개를 찾았어요.`
                : `${shownList.length}개를 찾았어요.`}
            </p>
          )}
          {moreAvailable && (
            <button type="button" className="more-btn" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? '불러오는 중이에요...' : '더 보기'}
            </button>
          )}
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
            triggerRef.current = e.currentTarget;
            const r = e.currentTarget.getBoundingClientRect();
            // Menu height (two 38px items + 6px padding + 1px border, each
            // side) above the button.
            setAccountMenu({ top: r.top - 90, left: Math.max(8, r.right - 184) });
          }}
        >
          <Icon name="more" size={18} />
        </button>
        {accountMenu && (
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label="계정 메뉴"
            onKeyDown={onMenuKeyDown}
            style={{ ...MENU_STYLE, top: accountMenu.top, left: accountMenu.left }}
          >
            <MenuItem icon="grid" label="계정 설정" onClick={() => confirmLeave() && router.push('/account')} />
            <MenuItem icon="logout" label="로그아웃" onClick={handleLogout} />
          </div>
        )}
      </div>
    </aside>
  );
}

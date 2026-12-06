'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from './icons';

// The composer's "+" button. Attachments (images or files to build from, or
// as reference material) are not supported yet, so both entries are shown
// disabled and marked "준비 중"; there is no file dialog or upload behind them.
const ITEMS = [
  { icon: 'image', label: '이미지 추가' },
  { icon: 'file', label: '파일 추가' },
] as const;

export function AttachMenu({ placement, disabled }: { placement: 'up' | 'down'; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    rootRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  function onMenuKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
    items[next]?.focus();
  }

  return (
    <div className="attach-menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="composer-icon-button"
        aria-label="첨부"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="plus" size={18} />
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label="첨부" className={`attach-popover attach-popover-${placement}`} onKeyDown={onMenuKeyDown}>
          {ITEMS.map((item) => (
            <div key={item.label} role="menuitem" tabIndex={-1} aria-disabled="true" className="attach-item">
              <Icon name={item.icon} size={16} />
              <span>{item.label}</span>
              <span className="model-badge">준비 중</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

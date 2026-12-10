'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

// Small pieces shared by the dashboard's files.

const FAILED = '불러오지 못했어요. 잠시 후 다시 시도해주세요.';

export async function getJson<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  try {
    const res = await fetch(url, { cache: 'no-store', ...init });
    const body = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, message: (body && typeof body.error === 'string' && body.error) || FAILED };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, message: '인터넷 연결을 확인하고 다시 시도해주세요.' };
  }
}

export const postJson = <T,>(url: string, body: unknown, method = 'POST') =>
  getJson<T>(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function when(iso: string | null): string {
  if (!iso) return '알 수 없어요';
  const d = new Date(iso);
  const min = Math.floor((Date.now() - d.getTime()) / 60000);
  const abs = d.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  if (min < 1) return `방금 전 (${abs})`;
  if (min < 60) return `${min}분 전 (${abs})`;
  if (min < 1440) return `${Math.floor(min / 60)}시간 전 (${abs})`;
  return abs;
}

/** A native <dialog>: focus stays inside, Esc closes. */
export function Dialog({ open, onClose, labelledBy, children }: { open: boolean; onClose: () => void; labelledBy: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dash-dialog"
      aria-labelledby={labelledBy}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {open && <div className="dash-dialogInner">{children}</div>}
    </dialog>
  );
}


const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * A stored value as people read it: times as "11월 14일 오후 9:31", dates as
 * "11월 14일", numbers with separators, yes/no in Korean. `numeric`: the
 * column is a number column (large numbers arrive as text).
 */
export function formatValue(v: unknown, numeric = false): string {
  if (v === null || v === undefined || v === '') return '(비어 있음)';
  if (typeof v === 'boolean') return v ? '예' : '아니요';
  if (typeof v === 'number') return v.toLocaleString('ko-KR', { maximumFractionDigits: 2 });
  if (typeof v === 'object') return `${formatValue((v as { text?: unknown }).text)}…`;
  const s = String(v);
  if (ISO_TIME.test(s) && !Number.isNaN(Date.parse(s))) {
    return new Date(s).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  if (ISO_DATE.test(s)) return `${Number(s.slice(5, 7))}월 ${Number(s.slice(8))}일`;
  if (numeric && NUMERIC.test(s)) return Number(s).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
  return s;
}

const SHORT = 60;

/** A value in a list: long text is cut, with a button to read all of it. */
export function CellValue({ value, numeric = false }: { value: unknown; numeric?: boolean }) {
  const [open, setOpen] = useState(false);
  const text = formatValue(value, numeric);
  if (text.length <= SHORT) return <>{text}</>;
  return (
    <>
      {open ? text : `${text.slice(0, SHORT)}…`}{' '}
      <button type="button" className="dash-more" onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }} aria-expanded={open}>
        {open ? '접기' : '전체 보기'}
      </button>
    </>
  );
}

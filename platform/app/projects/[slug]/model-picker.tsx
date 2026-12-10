'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { ModelCatalog, PickerModel } from '@/lib/model-catalog';
import { Icon } from './icons';

// The generation-model picker in the composer's bottom bar (start screen and
// workspace). Only the model that writes and modifies the app is chosen
// here; the discovery conversation keeps its fixed model.
//
// Catalogue: GET /api/models (lib/model-catalog.ts, from the generator's own
// catalogue), retried with backoff when it fails - every turn sends the model
// shown here, and the server refuses one without (the composer blocks sending
// until a model shows). Choice, in order: the model stored with the project
// (once the generation_model column exists), what this browser last chose for
// the project, what this user last chose anywhere, the catalogue's first
// pick (defaultModelId). Only models that can be chosen now are listed.
//
// The panel has one column per provider (columns wrap when more providers
// are added) with every selectable model, newest first. Hovering or focusing
// a row shows a detail card beside the panel; where there is no room for the
// card, or no hover (touch), the details show inline under the active row.

type ProviderMeta = { label: string; company: string; mark: 'circle' | 'diamond' | 'square' };

// Neutral marks of our own (shape + colour), not the providers' logos.
const PROVIDER_META: Record<string, ProviderMeta> = {
  claude: { label: 'Claude', company: 'Anthropic', mark: 'circle' },
  gemini: { label: 'Gemini', company: 'Google', mark: 'diamond' },
};

// Retry delays for a catalogue that could not be loaded (then every 30 s).
const RETRY_MS = [2000, 5000, 10000, 20000, 30000];

// Column order; providers not listed here follow in catalogue order.
const PROVIDER_ORDER = ['claude', 'gemini'];

const providerMeta = (provider: string): ProviderMeta =>
  PROVIDER_META[provider] ?? { label: provider, company: provider, mark: 'square' };

// Inside a provider column: newest first; equal versions in this family order.
const FAMILY_ORDER: Record<string, string[]> = {
  claude: ['sonnet', 'opus', 'haiku', 'fable'],
  gemini: ['pro', 'flash', 'flash-lite'],
};

// What each family is good at, for the detail card. Platform copy, plain and
// honest; versions, prices and limits come from the catalogue.
const FAMILY_TEXT: Record<string, string> = {
  'claude:opus': '복잡한 앱과 긴 작업에 가장 강한 모델이에요. 대신 느리고 비용이 높아요.',
  'claude:sonnet': '속도와 품질의 균형이 좋은 모델이에요.',
  'claude:haiku': '가장 빠르고 저렴한 Claude 모델이에요. 화면이 적은 단순한 앱에 맞아요.',
  'gemini:pro': '복잡한 앱에 맞는 Gemini의 상위 모델이에요. Flash보다 느려요.',
  'gemini:flash': '빠르고 가벼운 모델이에요. 보통 규모의 앱에 맞아요.',
  'gemini:flash-lite': 'Gemini 중 가장 가볍고 빠른 모델이에요. 단순한 앱에 맞아요.',
};

const projectKey = (slug: string) => `app-builder:model:project:${slug}`;
const userKeyFor = (user: string) => `app-builder:model:user:${user}`;

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private mode / blocked storage: the choice just is not remembered.
  }
}

export type ModelChoice = {
  catalog: ModelCatalog | null;
  /** The model shown as selected (null while loading or without a catalogue). */
  selected: PickerModel | null;
  select: (id: string) => void;
  /** What to send with a chat request: the model shown as selected (null only while the catalogue has not loaded). */
  requestModel: string | null;
  /** The last attempt to load the catalogue failed (it is being retried). */
  loadFailed: boolean;
};

/** Loads the catalogue (retried until it loads) and keeps this project's model choice. */
export function useModelChoice(slug: string, storedModel: string | null, userKey: string): ModelChoice {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (attempt: number) => {
      let data: ModelCatalog | null = null;
      try {
        const res = await fetch('/api/models', { cache: 'no-store' });
        data = res.ok ? await res.json() : null;
      } catch {
        data = null;
      }
      if (cancelled) return;
      if (!Array.isArray(data?.models)) {
        setLoadFailed(true);
        timer = setTimeout(() => load(attempt + 1), RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
        return;
      }
      // Only what can be chosen now is listed (premium or not configured: never shown).
      const models = data.models.filter((m) => m.available);
      const usable = (id: string | null) => !!id && models.some((m) => m.id === id);
      const remembered = [storedModel, readStorage(projectKey(slug)), readStorage(userKeyFor(userKey))].find(usable);
      setLoadFailed(false);
      setCatalog({ ...data, models });
      setChoice(remembered ?? (usable(data.defaultModelId) ? data.defaultModelId : models[0]?.id ?? null));
    };
    load(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [slug, storedModel, userKey]);

  const select = useCallback(
    (id: string) => {
      setChoice(id);
      writeStorage(projectKey(slug), id);
      writeStorage(userKeyFor(userKey), id);
    },
    [slug, userKey]
  );

  const selected = (choice && catalog?.models.find((m) => m.id === choice)) || null;
  return { catalog, selected, select, requestModel: selected ? selected.id : null, loadFailed };
}

// `models` is the newest version of each family first (`latestCount` rows),
// then the earlier versions under an "이전 버전" divider.
type Column = { provider: string; meta: ProviderMeta; models: PickerModel[]; latestCount: number };

function columnsOf(models: PickerModel[]): Column[] {
  const seen = [...new Set(models.map((m) => m.provider as string))];
  const providers = [...PROVIDER_ORDER.filter((p) => seen.includes(p)), ...seen.filter((p) => !PROVIDER_ORDER.includes(p))];
  return providers.map((provider) => {
    const order = FAMILY_ORDER[provider] ?? [];
    const rank = (f: string) => (order.includes(f) ? order.indexOf(f) : order.length);
    const list = models.filter((m) => m.provider === provider);
    const newest = new Map<string, number>();
    for (const m of list) newest.set(m.family, Math.max(newest.get(m.family) ?? -Infinity, m.sortKey));
    const isLatest = (m: PickerModel) => m.sortKey === newest.get(m.family);
    const latest = list
      .filter(isLatest)
      .sort((a, b) => b.sortKey - a.sortKey || rank(a.family) - rank(b.family) || a.displayName.localeCompare(b.displayName));
    // Earlier versions: grouped by family, newest first inside each.
    const older = list
      .filter((m) => !isLatest(m))
      .sort((a, b) => rank(a.family) - rank(b.family) || b.sortKey - a.sortKey || a.displayName.localeCompare(b.displayName));
    return { provider, meta: providerMeta(provider), models: [...latest, ...older], latestCount: latest.length };
  });
}

function describe(model: PickerModel, catalog: ModelCatalog): string | null {
  const base = FAMILY_TEXT[`${model.provider}:${model.family}`];
  if (!base) return null;
  const newest = Math.max(
    ...catalog.models.filter((m) => m.provider === model.provider && m.family === model.family).map((m) => m.sortKey)
  );
  const notes = [base];
  if (model.sortKey < newest) notes.push('이전 버전이에요.');
  if (/preview/i.test(model.displayName)) notes.push('미리보기(Preview) 버전이에요.');
  return notes.join(' ');
}

const usd = (n: number) => `$${n}`;

function facts(model: PickerModel): [string, string][] {
  const rows: [string, string][] = [
    ['제공', providerMeta(model.provider).company],
    ['버전', `${model.familyLabel} ${model.version}`],
    [
      '가격',
      model.inputUsdPerMTok !== null && model.outputUsdPerMTok !== null
        ? `입력 ${usd(model.inputUsdPerMTok)} / 출력 ${usd(model.outputUsdPerMTok)} · 1M 토큰`
        : '확인 중',
    ],
  ];
  if (model.maxOutputTokens !== null) rows.push(['최대 출력', `${model.maxOutputTokens.toLocaleString('ko-KR')} 토큰`]);
  rows.push(['요금제', model.tier === 'premium' ? '상위 요금제' : '기본']);
  return rows;
}

function ProviderMark({ provider, size = 10 }: { provider: string; size?: number }) {
  return <span aria-hidden="true" className={`provider-mark provider-mark-${providerMeta(provider).mark} provider-${provider}`} style={{ width: size, height: size }} />;
}

function ModelDetails({ model, catalog, inline }: { model: PickerModel; catalog: ModelCatalog; inline: boolean }) {
  const text = describe(model, catalog);
  return (
    <>
      {!inline && (
        <div className="model-card-head">
          <ProviderMark provider={model.provider} size={14} />
          <strong>{model.displayName}</strong>
        </div>
      )}
      {text && <p className="model-card-text">{text}</p>}
      <dl className="model-card-facts">
        {facts(model).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

// .model-row min-height in globals.css.
const ROW_HEIGHT = 38;
const GUTTER = 16;
const COLUMN_WIDTH = 236;
const CARD_WIDTH = 300;
const GAP = 8;

type Layout = { panel: CSSProperties; card: CSSProperties | null; inline: boolean };

export function ModelPicker({
  choice,
  placement,
  disabled,
}: {
  choice: ModelChoice;
  placement: 'up' | 'down';
  disabled?: boolean;
}) {
  const { catalog, selected, select } = choice;
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  // Set while a touch/pen press is in progress, so the focus it causes does
  // not count as "showing" a row in inline mode (see onRowClick).
  const pointerTypeRef = useRef<string | null>(null);
  const panelId = useId();
  const cardId = useId();

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setLayout(null);
    if (refocus) triggerRef.current?.focus();
  }, []);

  const columns = catalog ? columnsOf(catalog.models) : [];

  // Panel placement: fixed to the viewport, right-aligned with the composer,
  // below it ('down') or above it ('up'), flipped when the other side has
  // more room, and clamped so it never leaves the viewport. The detail card
  // goes beside the panel where it fits; otherwise details show inline.
  const measure = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const anchor = (trigger.closest('.composer') ?? trigger).getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const width = Math.min(columns.length * COLUMN_WIDTH + 16, vw - 2 * GUTTER);
    const left = Math.max(GUTTER, Math.min(anchor.right - width, vw - GUTTER - width));
    const below = vh - anchor.bottom - GAP - GUTTER;
    const above = anchor.top - GAP - GUTTER;
    const down = placement === 'down' ? below >= 320 || below >= above : !(above >= 320 || above >= below);
    const noHover = window.matchMedia('(hover: none)').matches;
    // The card is level with the panel's top edge (its bottom edge when the
    // panel opens upwards) and never taller than the panel's room.
    const vertical: CSSProperties = down
      ? { top: anchor.bottom + GAP, maxHeight: Math.max(160, below) }
      : { bottom: vh - anchor.top + GAP, maxHeight: Math.max(160, above) };
    let card: CSSProperties | null = null;
    if (!noHover) {
      if (left + width + GAP + CARD_WIDTH <= vw - GUTTER) card = { ...vertical, left: left + width + GAP, width: CARD_WIDTH };
      else if (left - GAP - CARD_WIDTH >= GUTTER) card = { ...vertical, left: left - GAP - CARD_WIDTH, width: CARD_WIDTH };
    }
    setLayout({ panel: { ...vertical, left, width }, card, inline: card === null });
  }, [columns.length, placement]);

  useLayoutEffect(() => {
    if (!open) return;
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, measure]);

  // Outside click closes; focus lands on the selected (or first) row.
  useEffect(() => {
    if (!open || !layout) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target) || cardRef.current?.contains(target)) return;
      close(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, layout, close]);

  const focusedOnOpen = useRef(false);
  useEffect(() => {
    if (!open) {
      focusedOnOpen.current = false;
      return;
    }
    if (!layout || focusedOnOpen.current) return;
    focusedOnOpen.current = true;
    const panel = panelRef.current;
    const first =
      panel?.querySelector<HTMLButtonElement>('.model-row[aria-pressed="true"]') ??
      panel?.querySelector<HTMLButtonElement>('.model-row:not([aria-disabled="true"])');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: 'nearest' });
  }, [open, layout]);

  // Inline mode: keep the details of the row just tapped or focused in view.
  useEffect(() => {
    if (open && layout?.inline && activeId) panelRef.current?.querySelector('.model-inline')?.scrollIntoView({ block: 'nearest' });
  }, [open, layout, activeId]);

  function onPanelKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const current = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.model-row');
    if (!current || !panelRef.current?.contains(current)) return;
    e.preventDefault();
    const col = Number(current.dataset.col);
    const row = Number(current.dataset.row);
    const rowsIn = (c: number) => [...panelRef.current!.querySelectorAll<HTMLButtonElement>(`.model-row[data-col="${c}"]`)];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const rows = rowsIn(col);
      const next = e.key === 'ArrowDown' ? (row + 1) % rows.length : (row - 1 + rows.length) % rows.length;
      rows[next]?.focus();
      return;
    }
    const nextCol = (col + (e.key === 'ArrowRight' ? 1 : -1) + columns.length) % columns.length;
    const rows = rowsIn(nextCol);
    rows[Math.min(row, rows.length - 1)]?.focus();
  }

  function pick(model: PickerModel) {
    if (!model.available) return;
    select(model.id);
    close(true);
  }

  function onRowClick(model: PickerModel) {
    const touch = pointerTypeRef.current !== null && pointerTypeRef.current !== 'mouse';
    pointerTypeRef.current = null;
    // Inline mode on touch: the first tap shows the row's details, the
    // second (or the button in the details) chooses it.
    if (layout?.inline && touch && activeId !== model.id) {
      setActiveId(model.id);
      return;
    }
    pick(model);
  }

  if (!catalog || catalog.models.length === 0) {
    return (
      <button type="button" className="model-trigger" disabled aria-label="생성 모델">
        <span className="model-trigger-name">{catalog ? '고를 수 있는 모델 없음' : choice.loadFailed ? '모델 다시 불러오는 중' : '모델 불러오는 중'}</span>
      </button>
    );
  }

  const maxLatest = Math.max(...columns.map((c) => c.latestCount));
  // False once the panel is too narrow for the columns to sit next to each
  // other (they wrap, and there is nothing to line up).
  const sideBySide = columns.length > 1 && typeof layout?.panel.width === 'number' && layout.panel.width >= columns.length * 228;
  const shownId = activeId ?? selected?.id ?? null;
  const shown = catalog.models.find((m) => m.id === shownId) ?? null;

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="model-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`생성 모델: ${selected?.displayName ?? '모델 고르기'}. 바꾸려면 누르세요.`}
        disabled={disabled}
        onClick={() => {
          if (open) close(false);
          else {
            setActiveId(null);
            setOpen(true);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setActiveId(null);
            setOpen(true);
          }
        }}
      >
        <span className="model-trigger-name">{selected?.displayName ?? '모델 고르기'}</span>
        <Icon name="chevron" size={14} />
      </button>

      {open &&
        layout &&
        createPortal(
          <>
            <div
              ref={panelRef}
              id={panelId}
              role="dialog"
              aria-label="생성 모델 선택"
              className="model-panel"
              style={layout.panel}
              onKeyDown={onPanelKeyDown}
            >
              <div className="model-columns">
                {columns.map((column, c) => (
                  <section key={column.provider} className="model-column" aria-label={column.meta.label}>
                    <h3>{column.meta.label}</h3>
                    {column.models.map((m, r) => {
                      const isSelected = m.id === selected?.id;
                      const showInline = layout.inline && m.id === shownId;
                      const older = r >= column.latestCount;
                      return (
                        <div key={m.id} className="model-row-wrap">
                          {older && r === column.latestCount && (
                            <>
                              {/* Columns with fewer newest models get blank rows,
                                  so the dividers line up across columns. */}
                              {sideBySide && maxLatest > column.latestCount && (
                                <div aria-hidden="true" style={{ height: (maxLatest - column.latestCount) * ROW_HEIGHT }} />
                              )}
                              <p className="model-subhead">이전 버전</p>
                            </>
                          )}
                          <button
                            type="button"
                            className={older ? 'model-row model-row-older' : 'model-row'}
                            data-col={c}
                            data-row={r}
                            aria-pressed={isSelected}
                            aria-disabled={!m.available || undefined}
                            aria-describedby={!layout.inline && m.id === shownId ? cardId : undefined}
                            onPointerDown={(e) => {
                              pointerTypeRef.current = e.pointerType;
                            }}
                            onPointerEnter={(e) => {
                              if (e.pointerType === 'mouse') setActiveId(m.id);
                            }}
                            onFocus={() => {
                              if (pointerTypeRef.current === null || pointerTypeRef.current === 'mouse') setActiveId(m.id);
                            }}
                            onClick={() => onRowClick(m)}
                          >
                            <ProviderMark provider={m.provider} />
                            <span className="model-row-name">{m.displayName}</span>
                            {isSelected && <Icon name="check" size={15} />}
                          </button>
                          {showInline && (
                            <div className="model-inline">
                              <ModelDetails model={m} catalog={catalog} inline />
                              {m.available && !isSelected && (
                                <button type="button" className="model-inline-use" onClick={() => pick(m)}>
                                  이 모델 사용
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </section>
                ))}
              </div>
            </div>
            {layout.card && shown && (
              <div ref={cardRef} id={cardId} className="model-card" role="note" style={layout.card}>
                <ModelDetails model={shown} catalog={catalog} inline={false} />
              </div>
            )}
          </>,
          document.body
        )}
    </div>
  );
}

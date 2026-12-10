'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  LOGIN_LABEL,
  LOGIN_METHODS,
  MAX_ITEMS,
  MAX_TEXT,
  SHARING_LABEL,
  type DesignSheet,
  type Mood,
  type SheetFeature,
  type SheetLoginMethod,
  type SheetLook,
  type SheetScheme,
} from '@/lib/design-sheet';
import { Icon } from './icons';

// The design sheet (설계서): what the AI understood, before anything is built.
// While the project is planned the creator edits it in place (every change is
// saved through POST /api/projects/[slug]/sheet) and builds from it; once the
// app exists it is shown read-only. Creator-set items carry "내가 정함"; what
// the AI added carries "AI가 추가" (features, screens) or "AI가 정함" (look,
// login, sharing), is built as it stands unless the creator switches it off or
// changes it, and keeps its reason behind "왜?". Nothing on the sheet blocks
// building except having no feature switched on: what cannot be made yet is
// settled in the conversation and only listed here.

const SCHEME_LABEL: Record<SheetScheme, string> = { light: '밝게', dark: '어둡게', system: '폰 밝기 모드 따라가기' };
// One plain line under each login method (what the people using the app will see).
const LOGIN_HINT: Record<SheetLoginMethod, string> = {
  none: '앱을 처음 열면 그 폰이 바로 사용자가 돼요. 폰을 바꾸거나 앱을 지우면 기록을 이어서 쓸 수 없어요.',
  simple: '이메일이 진짜인지 확인하지 않아서, 다른 사람의 이메일 주소로도 가입할 수 있어요.',
  email: '가입한 뒤 받은 확인 메일의 링크를 눌러야 쓸 수 있어요.',
  id: '아이디만 알면 누구나 그 사람으로 들어올 수 있어요. 테스트용 앱에 맞아요.',
};

type Props = {
  slug: string;
  sheet: DesignSheet;
  version: number;
  moods: Mood[];
  /** Edits and the build bar; false once the app exists (read-only). */
  editable: boolean;
  /** A request is in flight (chat turn or build): nothing can change meanwhile. */
  busy: boolean;
  /** /kit-preview/index.html when the static kit preview exists, else null. */
  kitPreview: string | null;
  onSaved: (sheet: DesignSheet, version: number) => void;
  onBuild: () => void;
  /** Read-only side panel: its close button. */
  onClose?: () => void;
};

const newFeatureId = () => `c${Date.now().toString(36)}`;
const withoutRef = (changed: string[], ref: string) => changed.filter((c) => c !== ref);
const asCreatorFeature = (f: SheetFeature, patch: Partial<SheetFeature>): SheetFeature => {
  const next: SheetFeature = { ...f, ...patch, source: 'creator' };
  delete next.reason;
  return next;
};
const asCreatorLook = (look: SheetLook, patch: Partial<SheetLook>): SheetLook => {
  const next: SheetLook = { ...look, ...patch, source: 'creator' };
  delete next.reason;
  return next;
};

/** A text that saves when the field is left (or Enter is pressed), not on every key. */
function EditableText({
  value,
  label,
  max,
  disabled,
  multiline = false,
  allowEmpty = false,
  className = '',
  onCommit,
}: {
  value: string;
  label: string;
  max: number;
  disabled: boolean;
  multiline?: boolean;
  allowEmpty?: boolean;
  className?: string;
  onCommit: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  // A description grows with its text: a fixed two-line box cut long
  // feature descriptions off.
  const areaRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [text]);
  // A new saved value (this edit, or a chat turn's) replaces what is typed.
  const [shownValue, setShownValue] = useState(value);
  if (shownValue !== value) {
    setShownValue(value);
    setText(value);
  }
  const commit = () => {
    const v = text.replace(/\s+/g, ' ').trim();
    if (v === value) return;
    if (!v && !allowEmpty) {
      setText(value);
      return;
    }
    onCommit(v);
  };
  const common = {
    className: `sheet-input ${className}`,
    value: text,
    maxLength: max,
    'aria-label': label,
    disabled,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(e.target.value),
    onBlur: commit,
  };
  return multiline ? (
    <textarea
      {...common}
      ref={areaRef}
      rows={1}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  ) : (
    <input {...common} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
  );
}

/** "왜?" for an AI choice: the reason, and a way to keep it as the creator's own. */
function WhyAi({ reason, disabled, onKeep }: { reason?: string; disabled: boolean; onKeep?: () => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" className="sheet-why" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        왜?
      </button>
      {open && (
        <div className="sheet-why-body" id={id}>
          <p>{reason || 'AI가 대화 내용을 보고 정했어요.'}</p>
          {onKeep && (
            <button type="button" className="sheet-small-button" disabled={disabled} onClick={onKeep}>
              이대로 정하기
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function SheetPanel({ slug, sheet, version, moods, editable, busy, kitPreview, onSaved, onBuild, onClose }: Props) {
  // What is on screen: the saved sheet, or an edit being saved right now.
  const [pending, setPending] = useState<DesignSheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lookOpen, setLookOpen] = useState(false);
  const [newFeature, setNewFeature] = useState('');
  const [newData, setNewData] = useState('');
  const [confirming, setConfirming] = useState(false);
  const shown = pending ?? sheet;
  const saving = pending !== null;
  const locked = !editable || busy || saving;

  async function save(next: DesignSheet) {
    setError(null);
    setPending(next);
    try {
      const res = await fetch(`/api/projects/${slug}/sheet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sheet: next, baseVersion: version }),
      });
      const data: { sheet?: DesignSheet; sheetVersion?: number; error?: string } | null = await res.json().catch(() => null);
      if (!res.ok || !data?.sheet || typeof data.sheetVersion !== 'number') {
        setError(data?.error ?? '설계서를 저장하지 못했어요. 잠시 후 다시 해 주세요.');
        return;
      }
      onSaved(data.sheet, data.sheetVersion);
    } catch {
      setError('서버와 연결이 끊겨서 저장하지 못했어요. 잠시 후 다시 해 주세요.');
    } finally {
      setPending(null);
    }
  }

  const setFeature = (id: string, patch: Partial<SheetFeature>) =>
    save({
      ...shown,
      features: shown.features.map((f) => (f.id === id ? asCreatorFeature(f, patch) : f)),
      changed: withoutRef(shown.changed, `feature:${id}`),
    });
  const setLook = (patch: Partial<SheetLook>) => save({ ...shown, look: asCreatorLook(shown.look, patch), changed: withoutRef(shown.changed, 'look') });
  // A sheet made before the login item existed: a shared app is built with 'simple', otherwise as before (e-mail confirmation).
  const loginMethod: SheetLoginMethod = shown.login?.method ?? (shown.sharing?.shared ? 'simple' : 'email');
  const setLogin = (method: SheetLoginMethod) => save({ ...shown, login: { method, source: 'creator' }, changed: withoutRef(shown.changed, 'login') });
  // Several people's data or each on their own: the build follows it (a sheet without it is decided by the build).
  const setShared = (shared: boolean) =>
    save({
      ...shown,
      sharing: { shared, source: 'creator', access: shared === shown.sharing?.shared ? shown.sharing.access : [] },
      changed: withoutRef(shown.changed, 'sharing'),
    });

  const isChanged = (ref: string) => shown.changed.includes(ref);
  const featureTitle = (id: string) => shown.features.find((f) => f.id === id);
  const mood = moods.find((m) => m.key === shown.look.mood) ?? moods[0];
  const moodColor = shown.look.primary ?? (shown.look.scheme === 'dark' ? mood?.primary.dark : mood?.primary.light) ?? null;
  const aiCount =
    shown.features.filter((f) => f.source === 'ai').length +
    shown.screens.filter((s) => s.source === 'ai').length +
    (shown.look.source === 'ai' ? 1 : 0) +
    (shown.login?.source === 'ai' ? 1 : 0) +
    (shown.sharing?.source === 'ai' ? 1 : 0);
  // "AI가 정한 것 N개": the first of them brought into view, its "왜?"
  // focused. Only the sheet's own list scrolls (scrollIntoView would also
  // scroll the workspace around it).
  const jumpToAiItem = () => {
    const item = document.querySelector<HTMLElement>('.sheet-panel [data-ai-item]');
    const list = item?.closest<HTMLElement>('.sheet-scroll');
    if (item && list) {
      const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
      list.scrollTo({ top: Math.max(0, top - list.clientHeight / 3), behavior: 'smooth' });
    }
    item?.querySelector<HTMLElement>('.sheet-why')?.focus({ preventScroll: true });
  };
  const onCount = shown.features.filter((f) => f.on).length;
  const buildBlocked = onCount === 0;

  // `aiLabel`: "AI가 추가" for what the AI put on the sheet (features,
  // screens), "AI가 정함" for a choice it made (look, login, sharing).
  const tags = (source: 'creator' | 'ai', ref: string, aiLabel = 'AI가 정함') => (
    <>
      {source === 'creator' ? <span className="sheet-tag sheet-tag-mine">내가 정함</span> : <span className="sheet-tag sheet-tag-ai">{aiLabel}</span>}
      {isChanged(ref) && <span className="sheet-tag sheet-tag-changed">바뀜</span>}
    </>
  );

  return (
    <section className="sheet-panel" aria-label="설계서">
      <header className="panel-header">
        <div className="panel-title">
          <Icon name="file" size={17} />
          <h2>설계서</h2>
          {saving && <span className="sheet-saving">저장하는 중...</span>}
        </div>
        {onClose && (
          <div className="panel-tools">
            <button className="icon-button" aria-label="설계서 닫기" onClick={onClose}>
              <Icon name="x" size={18} />
            </button>
          </div>
        )}
      </header>

      <div className="sheet-scroll">
        {!editable && <p className="sheet-note">이 앱을 만든 설계서예요. 앱을 바꾸고 싶으면 대화로 말해 주세요.</p>}
        {error && (
          <p className="sheet-error" role="alert">
            {error}
          </p>
        )}

        <div className="sheet-head">
          {editable ? (
            <EditableText
              className="sheet-app-name"
              value={shown.appName}
              label="앱 이름"
              max={MAX_TEXT.appName}
              disabled={locked}
              onCommit={(v) => save({ ...shown, appName: v, changed: withoutRef(shown.changed, 'appName') })}
            />
          ) : (
            <h3 className="sheet-app-name">{shown.appName}</h3>
          )}
          {editable ? (
            <EditableText
              value={shown.summary}
              label="한 줄 소개"
              max={MAX_TEXT.summary}
              disabled={locked}
              allowEmpty
              onCommit={(v) => save({ ...shown, summary: v, changed: withoutRef(shown.changed, 'summary') })}
            />
          ) : (
            shown.summary && <p className="sheet-summary">{shown.summary}</p>
          )}
          {(isChanged('appName') || isChanged('summary')) && <span className="sheet-tag sheet-tag-changed">바뀜</span>}
        </div>

        <section className="sheet-section" aria-labelledby="sheet-features">
          <h4 id="sheet-features">
            기능 <small>{onCount}개 만들어요</small>
          </h4>
          <ul className="sheet-list">
            {shown.features.map((f) => (
              <li key={f.id} className={`sheet-item ${f.on ? '' : 'is-off'}`} data-ai-item={f.source === 'ai' || undefined}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={f.on}
                  aria-label={`${f.title} 만들기`}
                  className="sheet-switch"
                  disabled={locked}
                  onClick={() => setFeature(f.id, { on: !f.on })}
                >
                  <span />
                </button>
                <div className="sheet-item-body">
                  {editable ? (
                    <>
                      <EditableText value={f.title} label="기능 이름" max={MAX_TEXT.title} disabled={locked} className="sheet-strong" onCommit={(v) => setFeature(f.id, { title: v })} />
                      <EditableText value={f.what} label={`${f.title} 설명`} max={MAX_TEXT.what} disabled={locked} multiline allowEmpty onCommit={(v) => setFeature(f.id, { what: v })} />
                    </>
                  ) : (
                    <>
                      <b>{f.title}</b>
                      {f.what && <p>{f.what}</p>}
                    </>
                  )}
                  {!f.on && <p className="sheet-off-note">꺼 둔 기능은 만들지 않아요. 켜면 만들어요.</p>}
                  <div className="sheet-tags">
                    {tags(f.source, `feature:${f.id}`, 'AI가 추가')}
                    {f.source === 'ai' && <WhyAi reason={f.reason} disabled={locked} onKeep={editable ? () => setFeature(f.id, {}) : undefined} />}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {editable && (
            <form
              className="sheet-add"
              onSubmit={(e) => {
                e.preventDefault();
                const title = newFeature.replace(/\s+/g, ' ').trim();
                if (!title) return;
                setNewFeature('');
                save({ ...shown, features: [...shown.features, { id: newFeatureId(), title, what: '', source: 'creator', on: true }] });
              }}
            >
              <input
                className="sheet-input"
                value={newFeature}
                maxLength={MAX_TEXT.title}
                onChange={(e) => setNewFeature(e.target.value)}
                placeholder="더 넣을 기능 이름"
                aria-label="더 넣을 기능 이름"
                disabled={locked || shown.features.length >= MAX_ITEMS.features}
              />
              <button type="submit" className="sheet-small-button" disabled={locked || !newFeature.trim()}>
                <Icon name="plus" size={15} /> 기능 더하기
              </button>
            </form>
          )}
        </section>

        <section className="sheet-section" aria-labelledby="sheet-screens">
          <h4 id="sheet-screens">화면</h4>
          <ul className="sheet-list">
            {shown.screens.map((s, i) => (
              <li key={`${s.name}-${i}`} className="sheet-item" data-ai-item={s.source === 'ai' || undefined}>
                <div className="sheet-item-body">
                  {editable ? (
                    <>
                      <EditableText
                        value={s.name}
                        label="화면 이름"
                        max={MAX_TEXT.screenName}
                        disabled={locked}
                        className="sheet-strong"
                        onCommit={(v) =>
                          shown.screens.some((o, n) => n !== i && o.name === v)
                            ? setError('같은 이름의 화면이 이미 있어요.')
                            : save({ ...shown, screens: shown.screens.map((o, n) => (n === i ? { ...o, name: v, source: 'creator' } : o)), changed: withoutRef(shown.changed, `screen:${s.name}`) })
                        }
                      />
                      <EditableText
                        value={s.shows}
                        label={`${s.name} 화면에 있는 것`}
                        max={MAX_TEXT.shows}
                        disabled={locked}
                        multiline
                        allowEmpty
                        onCommit={(v) => save({ ...shown, screens: shown.screens.map((o, n) => (n === i ? { ...o, shows: v, source: 'creator' } : o)), changed: withoutRef(shown.changed, `screen:${s.name}`) })}
                      />
                    </>
                  ) : (
                    <>
                      <b>{s.name}</b>
                      {s.shows && <p>{s.shows}</p>}
                    </>
                  )}
                  {s.features.length > 0 && (
                    <p className="sheet-chips" aria-label="이 화면의 기능">
                      {s.features.map((id) => {
                        const f = featureTitle(id);
                        return f ? (
                          <span key={id} className={f.on ? 'sheet-chip' : 'sheet-chip is-off'}>
                            {f.title}
                            {!f.on && ' (꺼 둠)'}
                          </span>
                        ) : null;
                      })}
                    </p>
                  )}
                  <div className="sheet-tags">
                    {tags(s.source, `screen:${s.name}`, 'AI가 추가')}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="sheet-section" aria-labelledby="sheet-data">
          <h4 id="sheet-data">저장하는 것</h4>
          {shown.data.length === 0 ? (
            <p className="sheet-muted">따로 저장하는 것은 없어요.</p>
          ) : (
            <>
              {shown.sharing?.shared === false && (
                <p className="sheet-muted">{loginMethod === 'none' ? '저장한 것은 그 폰에만 남아요.' : '사용자마다 자기 데이터만 봐요.'}</p>
              )}
              <ul className="sheet-list">
                {shown.data.map((d, i) => (
                  <li key={`${d}-${i}`} className="sheet-item sheet-item-row">
                    {editable ? (
                      <EditableText
                        value={d}
                        label="저장하는 것"
                        max={MAX_TEXT.data}
                        disabled={locked}
                        onCommit={(v) => save({ ...shown, data: shown.data.map((o, n) => (n === i ? v : o)) })}
                      />
                    ) : (
                      <span>{d}</span>
                    )}
                    {isChanged(`data:${d}`) && <span className="sheet-tag sheet-tag-changed">바뀜</span>}
                    {editable && (
                      <button type="button" className="sheet-small-button" disabled={locked} aria-label={`${d} 빼기`} onClick={() => save({ ...shown, data: shown.data.filter((_, n) => n !== i) })}>
                        빼기
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {editable && (
            <form
              className="sheet-add"
              onSubmit={(e) => {
                e.preventDefault();
                const t = newData.replace(/\s+/g, ' ').trim();
                if (!t || shown.data.includes(t)) return;
                setNewData('');
                save({ ...shown, data: [...shown.data, t] });
              }}
            >
              <input
                className="sheet-input"
                value={newData}
                maxLength={MAX_TEXT.data}
                onChange={(e) => setNewData(e.target.value)}
                placeholder="더 저장할 것 (예: 메모)"
                aria-label="더 저장할 것"
                disabled={locked || shown.data.length >= MAX_ITEMS.data}
              />
              <button type="submit" className="sheet-small-button" disabled={locked || !newData.trim()}>
                <Icon name="plus" size={15} /> 더하기
              </button>
            </form>
          )}
        </section>

        <section className="sheet-section" aria-labelledby="sheet-look">
          <h4 id="sheet-look">디자인</h4>
          <div className="sheet-look-line" data-ai-item={shown.look.source === 'ai' || undefined}>
            {moodColor && <i className="sheet-swatch" style={{ background: moodColor }} aria-hidden="true" />}
            <span>
              {mood?.name ?? shown.look.mood} · {SCHEME_LABEL[shown.look.scheme]}
              {shown.look.layout ? ` · ${shown.look.layout}` : ''}
            </span>
            {tags(shown.look.source, 'look')}
            {shown.look.source === 'ai' && <WhyAi reason={shown.look.reason} disabled={locked} onKeep={editable ? () => setLook({}) : undefined} />}
            {editable && (
              <button type="button" className="sheet-small-button" aria-expanded={lookOpen} onClick={() => setLookOpen((v) => !v)}>
                {lookOpen ? '접기' : '바꾸기'}
              </button>
            )}
          </div>
          {editable && lookOpen && (
            <div className={`sheet-look-edit ${kitPreview ? 'with-kit' : ''}`}>
              <div className="sheet-look-controls">
                <fieldset disabled={locked}>
                  <legend>분위기</legend>
                  <div className="sheet-moods">
                    {moods.map((m) => (
                      <label key={m.key} className={`sheet-mood ${m.key === shown.look.mood ? 'is-on' : ''}`} title={m.character}>
                        <input
                          type="radio"
                          className="sheet-sr"
                          name="sheet-mood"
                          checked={m.key === shown.look.mood}
                          // A new mood brings its own colour, unless the
                          // creator picked one themselves.
                          onChange={() => setLook({ mood: m.key, ...(shown.look.primaryPicked ? {} : { primary: undefined, primaryPicked: undefined }) })}
                        />
                        <i className="sheet-swatch" style={{ background: m.primary.light ?? '#888' }} aria-hidden="true" />
                        <span>{m.name}</span>
                      </label>
                    ))}
                  </div>
                  {mood?.character && <p className="sheet-mood-desc">{mood.name} · {mood.character}</p>}
                </fieldset>
                <fieldset disabled={locked}>
                  <legend>밝게 / 어둡게</legend>
                  <div className="sheet-options sheet-options-row">
                    {(Object.keys(SCHEME_LABEL) as SheetScheme[]).map((k) => (
                      <label key={k} className={`sheet-option ${k === shown.look.scheme ? 'is-on' : ''}`}>
                        <input type="radio" name="sheet-scheme" checked={k === shown.look.scheme} onChange={() => setLook({ scheme: k })} />
                        <span>{SCHEME_LABEL[k]}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <fieldset disabled={locked}>
                  <legend>대표 색</legend>
                  <div className="sheet-options sheet-options-row">
                    <label className={`sheet-option ${shown.look.primary ? '' : 'is-on'}`}>
                      <input type="radio" name="sheet-color" checked={!shown.look.primary} onChange={() => setLook({ primary: undefined, primaryPicked: undefined })} />
                      <span>분위기 색 그대로</span>
                    </label>
                    <label className={`sheet-option ${shown.look.primary ? 'is-on' : ''}`}>
                      <span>색 직접 고르기</span>
                      <input
                        type="color"
                        value={shown.look.primary ?? mood?.primary.light ?? '#4d46d8'}
                        onChange={(e) => setLook({ primary: e.target.value.toLowerCase(), primaryPicked: true })}
                        aria-label="대표 색 고르기"
                      />
                    </label>
                  </div>
                </fieldset>
                <label className="sheet-field">
                  <span>화면 배치 (선택)</span>
                  <EditableText value={shown.look.layout ?? ''} label="화면 배치" max={MAX_TEXT.layout} disabled={locked} allowEmpty onCommit={(v) => setLook({ layout: v || undefined })} />
                </label>
              </div>
              {/* Only rendered while this section is open: the kit preview is
                  about 10 MB. Platform's own static page, not app code. */}
              {kitPreview && (
                <figure className="sheet-kit">
                  <figcaption>이 분위기는 이렇게 보여요</figcaption>
                  <div className="sheet-kit-phone">
                    <iframe
                      key={`${shown.look.mood}-${shown.look.scheme}`}
                      title="분위기 미리보기"
                      loading="lazy"
                      src={`${kitPreview}#kit=cafe&mood=${encodeURIComponent(shown.look.mood)}&scheme=${shown.look.scheme === 'dark' ? 'dark' : 'light'}`}
                      sandbox="allow-scripts allow-same-origin"
                    />
                  </div>
                  <p className="sheet-muted">예시 화면이에요. 색은 분위기 색으로 보여요.</p>
                </figure>
              )}
            </div>
          )}
        </section>

        {shown.sharing && (
          <section className="sheet-section" aria-labelledby="sheet-sharing">
            <h4 id="sheet-sharing">함께 쓰기</h4>
            <div className="sheet-look-line" data-ai-item={shown.sharing.source === 'ai' || undefined}>
              <span>{shown.sharing.shared ? SHARING_LABEL.shared : SHARING_LABEL.alone}</span>
              {tags(shown.sharing.source, 'sharing')}
              {shown.sharing.source === 'ai' && (
                <WhyAi reason={shown.sharing.reason} disabled={locked} onKeep={editable ? () => setShared(shown.sharing?.shared ?? false) : undefined} />
              )}
            </div>
            {editable && (
              <fieldset className="sheet-login-edit" disabled={locked}>
                <legend className="sheet-sr">함께 쓰는지 고르기</legend>
                <div className="sheet-options">
                  {[true, false].map((k) => (
                    <label key={String(k)} className={`sheet-option ${k === shown.sharing?.shared ? 'is-on' : ''}`}>
                      <input type="radio" name="sheet-sharing" checked={k === shown.sharing?.shared} onChange={() => setShared(k)} />
                      <span>{k ? SHARING_LABEL.shared : SHARING_LABEL.alone}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {shown.sharing.access.length > 0 && (
              <ul className="sheet-access" aria-label="누가 무엇을 보고 바꾸는지">
                {shown.sharing.access.map((a, i) => (
                  <li key={`${a}-${i}`}>{a}</li>
                ))}
              </ul>
            )}
            {shown.sharing.shared && shown.sharing.access.length === 0 && (
              <p className="sheet-muted">누가 무엇을 보고 바꾸는지는 대화로 알려 주시면 설계서에 적어 둘게요.</p>
            )}
          </section>
        )}

        <section className="sheet-section" aria-labelledby="sheet-login">
          <h4 id="sheet-login">로그인 방식</h4>
          <div className="sheet-look-line" data-ai-item={shown.login?.source === 'ai' || undefined}>
            <span>{LOGIN_LABEL[loginMethod]}</span>
            {shown.login && tags(shown.login.source, 'login')}
            {shown.login?.source === 'ai' && <WhyAi reason={shown.login.reason} disabled={locked} onKeep={editable ? () => setLogin(loginMethod) : undefined} />}
          </div>
          {editable ? (
            <fieldset className="sheet-login-edit" disabled={locked}>
              <legend className="sheet-sr">로그인 방식 고르기</legend>
              <div className="sheet-options">
                {LOGIN_METHODS.map((k) => (
                  <label key={k} className={`sheet-option ${k === loginMethod ? 'is-on' : ''}`}>
                    <input type="radio" name="sheet-login" checked={k === loginMethod} onChange={() => setLogin(k)} />
                    <span>
                      {LOGIN_LABEL[k]}
                      <small>{LOGIN_HINT[k]}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="sheet-muted">{LOGIN_HINT[loginMethod]}</p>
          )}
          {loginMethod === 'id' && shown.sharing?.shared && (
            <p className="sheet-error" role="note">
              아이디만 입력하는 방식이라, 사장님 아이디를 아는 사람은 누구나 사장님 화면에 들어올 수 있어요. 실제로 쓰기 전에 로그인 방식을 바꿔 주세요.
            </p>
          )}
        </section>

        {shown.limits.length > 0 && (
          <section className="sheet-section" aria-labelledby="sheet-limits">
            <h4 id="sheet-limits">아직 안 되는 것</h4>
            <p className="sheet-muted">대화에서 말씀하셨지만 지금은 만들 수 없는 것이에요. 만들기에는 영향이 없어요.</p>
            <ul className="sheet-list">
              {shown.limits.map((g, i) => (
                <li key={i} className="sheet-item sheet-limit">
                  <div className="sheet-item-body">
                    <b>{g.feature}</b>
                    <p>{g.whatYouGetInstead}</p>
                    <p className="sheet-muted">{g.whyMissing}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {shown.answered.length > 0 && (
          <section className="sheet-section" aria-labelledby="sheet-answered">
            <h4 id="sheet-answered">AI가 대신 정한 것</h4>
            <ul className="sheet-list">
              {shown.answered.map((a, i) => (
                <li key={i} className="sheet-item">
                  <div className="sheet-item-body">
                    <b>{a.question}</b>
                    <p>{a.answer}</p>
                  </div>
                </li>
              ))}
            </ul>
            {editable && <p className="sheet-muted">다르게 하고 싶으면 대화로 말해 주세요.</p>}
          </section>
        )}
      </div>

      {editable && (
        <footer className="sheet-bar">
          <p className="sheet-bar-caption">이 설계서에 적힌 기능과 화면으로 만들어요. 꺼 둔 기능은 넣지 않아요.</p>
          {buildBlocked ? (
            <div className="sheet-bar-row">
              <span className="sheet-count sheet-open-note">켜 둔 기능이 없어요. 만들 기능을 하나 이상 켜 주세요.</span>
            </div>
          ) : confirming ? (
            <div className="sheet-bar-row">
              <span className="sheet-count">만들기를 시작하면 몇 분 걸려요. 시작할까요?</span>
              <button type="button" className="sheet-build sheet-build-secondary" onClick={() => setConfirming(false)}>
                취소
              </button>
              <button
                type="button"
                className="sheet-build"
                disabled={locked}
                onClick={() => {
                  setConfirming(false);
                  onBuild();
                }}
              >
                시작하기
              </button>
            </div>
          ) : (
            <div className="sheet-bar-row">
              {aiCount > 0 ? (
                <button type="button" className="sheet-count sheet-count-link" onClick={jumpToAiItem}>
                  AI가 정한 것 {aiCount}개 살펴보기
                  <small>&apos;AI가 추가&apos;·&apos;AI가 정함&apos;이 붙은 것이에요. 그대로 두면 그대로 만들어요.</small>
                </button>
              ) : (
                <span className="sheet-count">모두 직접 정했어요</span>
              )}
              <button type="button" className="sheet-build" disabled={locked} onClick={() => setConfirming(true)}>
                이대로 만들기
                {aiCount > 0 && <small>AI가 정한 것도 그대로 넣어 만들어요</small>}
              </button>
            </div>
          )}
        </footer>
      )}
    </section>
  );
}

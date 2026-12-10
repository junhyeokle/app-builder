'use client';

import { useEffect, useState } from 'react';
import { fieldName } from '@/lib/app-data-words';
import { CellValue, Dialog, formatValue, getJson, postJson } from './shared';

// This app's own dashboard sections (lib/dashboard-spec.ts): which ones, in
// what order and with which titles differs per app. Every number and item is
// real (GET /api/projects/[slug]/app-data/widgets); a change made here goes
// through the audited row route, with a confirmation and a log entry.

type Filter = { column: string; equals: string | number | boolean };
type Section = {
  id: string;
  type: 'stat' | 'trend' | 'list' | 'breakdown' | 'people' | 'action';
  title: string;
  table?: string;
  column?: string;
  columns?: string[];
  agg?: string;
  period?: string;
  unit?: string;
  days?: number;
  filter?: Filter;
  /** Korean names of the columns this section shows (generator/lib/dashboard-spec.js). */
  columnLabels?: Record<string, string>;
};
type Cell = string | number | boolean | null | { text: string; truncated: true };
type ItemRow = { id: string | null; values: Record<string, Cell> };
type Data = {
  id: string;
  error?: boolean;
  value?: number | null;
  days?: { day: string; value: number }[];
  items?: { value: unknown; label: Cell; count: number }[];
  more?: boolean;
  total?: number;
  rows?: ItemRow[];
  readOnly?: boolean;
  choices?: (string | boolean)[];
  count?: number;
  users?: { label: string; rows: number; lastAt: string | null }[];
};
type Payload = { spec: { source: 'ai' | 'fallback'; labels?: Record<string, string>; sections: Section[] } | null; layout: { order: string[]; hidden: string[] } | null; sections: Data[] };
type LogEntry = { at: string; text: string };

const num = (n: number) => n.toLocaleString('ko-KR', { maximumFractionDigits: 1 });
const show = (v: Cell | unknown): string => formatValue(v);
const colName = (s: Section, c: string) => s.columnLabels?.[c] ?? fieldName(c);
const dayLabel = (d: string) => `${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일`;

function arrange(sections: Section[], layout: Payload['layout']): Section[] {
  const order = layout?.order ?? [];
  const pos = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length + sections.findIndex((s) => s.id === id) : i;
  };
  return [...sections].sort((a, b) => pos(a.id) - pos(b.id));
}

export function AppSections({
  slug,
  onToast,
  onLog,
  onLabels,
}: {
  slug: string;
  onToast: (m: string) => void;
  onLog: (log: LogEntry[]) => void;
  onLabels: (labels: Record<string, string>) => void;
}) {
  const [load, setLoad] = useState<{ state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; data: Payload }>({ state: 'loading' });
  const [editing, setEditing] = useState(false);
  const [order, setOrder] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [change, setChange] = useState<{ section: Section; row: ItemRow; to: string | boolean } | null>(null);
  const url = `/api/projects/${slug}/app-data/widgets`;

  const apply = (res: Awaited<ReturnType<typeof getJson<Payload>>>) => {
    setLoad(res.ok ? { state: 'ok', data: res.data } : { state: 'error', message: res.message });
    if (res.ok && res.data.spec) {
      onLabels(res.data.spec.labels ?? {});
      const arranged = arrange(res.data.spec.sections, res.data.layout);
      setOrder(arranged.map((s) => s.id));
      setHidden(res.data.layout?.hidden ?? []);
    }
  };

  useEffect(() => {
    let live = true;
    getJson<Payload>(url).then((res) => live && apply(res));
    return () => {
      live = false;
    };
    // `apply` only sets this component's state; loading again is keyed on the address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  async function reload() {
    apply(await getJson<Payload>(url));
  }

  async function saveLayout() {
    setSaving(true);
    setSaveError(null);
    const res = await postJson<{ ok: true }>(`/api/projects/${slug}/dashboard-layout`, { layout: { order, hidden } });
    setSaving(false);
    if (!res.ok) return setSaveError(res.message);
    setEditing(false);
    onToast('대시보드 구성을 저장했어요.');
    if (load.state === 'ok') setLoad({ state: 'ok', data: { ...load.data, layout: { order, hidden } } });
  }

  function move(id: string, by: number) {
    setOrder((o) => {
      const i = o.indexOf(id);
      const j = i + by;
      if (i < 0 || j < 0 || j >= o.length) return o;
      const next = [...o];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  if (load.state === 'loading') {
    return (
      <section className="dash-card" aria-labelledby="app-h" aria-busy="true">
        <div className="dash-cardHead">
          <h2 id="app-h">이 앱의 현황</h2>
        </div>
        <div className="dash-cardBody">
          <p className="dash-note">이 앱에 맞는 칸을 고르는 중이에요. 다른 칸은 그동안 그대로 쓸 수 있어요.</p>
          <div className="dash-skeleton" />
        </div>
      </section>
    );
  }
  if (load.state === 'error') {
    return (
      <section className="dash-card" aria-labelledby="app-h">
        <div className="dash-cardHead">
          <h2 id="app-h">이 앱의 현황</h2>
        </div>
        <div className="dash-cardBody">
          <p className="dash-error" role="alert">{load.message}</p>
          <div className="dash-actions">
            <button className="dash-btn" onClick={() => { setLoad({ state: 'loading' }); void reload(); }}>다시 불러오기</button>
          </div>
        </div>
      </section>
    );
  }
  const { spec, sections } = load.data;
  if (!spec || spec.sections.length === 0) return null;
  const byId = new Map(spec.sections.map((s) => [s.id, s]));
  const dataOf = (id: string) => sections.find((d) => d.id === id);
  // People are on the fixed users card; an older spec's people section would repeat it.
  const shown = order
    .map((id) => byId.get(id))
    .filter((s): s is Section => !!s && s.type !== 'people' && (editing || !hidden.includes(s.id)));
  const stats = shown.filter((s) => s.type === 'stat');
  const others = shown.filter((s) => s.type !== 'stat');

  const controls = (s: Section) =>
    editing && (
      <div className="dash-actions" role="group" aria-label={`${s.title} 위치`}>
        <button className="dash-btn" onClick={() => move(s.id, -1)} disabled={order.indexOf(s.id) === 0} aria-label={`${s.title} 위로`}>↑</button>
        <button className="dash-btn" onClick={() => move(s.id, 1)} disabled={order.indexOf(s.id) === order.length - 1} aria-label={`${s.title} 아래로`}>↓</button>
        <button
          className="dash-btn"
          aria-pressed={hidden.includes(s.id)}
          onClick={() => setHidden((h) => (h.includes(s.id) ? h.filter((x) => x !== s.id) : [...h, s.id]))}
        >
          {hidden.includes(s.id) ? '다시 보이기' : '숨기기'}
        </button>
      </div>
    );

  return (
    <section aria-labelledby="app-h" className="dash-appsections">
      <div className="dash-appHead">
        <div>
          <h2 id="app-h">이 앱의 현황</h2>
          <p className="dash-note">{spec.source === 'ai' ? 'AI가 이 앱에 맞춰 고른 칸이에요.' : '이 앱의 데이터에서 자동으로 고른 칸이에요.'}</p>
        </div>
        {editing ? (
          <div className="dash-actions">
            <button className="dash-btn dash-primary" onClick={saveLayout} disabled={saving}>{saving ? '저장하는 중이에요…' : '구성 저장'}</button>
            <button className="dash-btn" onClick={() => { setEditing(false); void reload(); }} disabled={saving}>취소</button>
          </div>
        ) : (
          <button className="dash-btn" onClick={() => setEditing(true)}>대시보드 구성 바꾸기</button>
        )}
      </div>
      {saveError && <p className="dash-error" role="alert">{saveError}</p>}
      {editing && <p className="dash-note">칸의 순서를 바꾸거나 숨길 수 있어요. 숨긴 칸은 흐리게 보여요. 저장하면 이 앱의 대시보드에만 적용돼요.</p>}

      {stats.length > 0 && (
        <ul className="dash-tiles">
          {stats.map((s) => {
            const d = dataOf(s.id);
            return (
              <li key={s.id} className={`dash-tile ${hidden.includes(s.id) ? 'dash-dim' : ''}`}>
                <span className="dash-tileLabel">{s.title}</span>
                {d?.error ? (
                  <span className="dash-note">불러오지 못했어요</span>
                ) : d?.value === null || d?.value === undefined ? (
                  <span className="dash-tileValue">-</span>
                ) : (
                  <span className="dash-tileValue">
                    {num(d.value)}
                    <small>{s.unit}</small>
                  </span>
                )}
                {d && !d.error && d.value === 0 && <span className="dash-note">아직 없어요</span>}
                {controls(s)}
              </li>
            );
          })}
        </ul>
      )}

      <div className="dash-sectionGrid">
        {others.map((s, i) => (
          <article
            key={s.id}
            // A card left alone on its row takes the whole row.
            className={`dash-card ${i === others.length - 1 && others.length % 2 === 1 ? 'dash-span2' : ''} ${hidden.includes(s.id) ? 'dash-dim' : ''}`}
            aria-labelledby={`sec-${s.id}`}
          >
            <div className="dash-cardHead">
              <h3 id={`sec-${s.id}`} className="dash-h3">{s.title}</h3>
            </div>
            <div className="dash-cardBody">
              <SectionBody section={s} data={dataOf(s.id)} onChange={(row, to) => setChange({ section: s, row, to })} />
              {controls(s)}
            </div>
          </article>
        ))}
      </div>

      {change && (
        <ChangeDialog
          slug={slug}
          change={change}
          onClose={() => setChange(null)}
          onDone={(message, log) => {
            setChange(null);
            onToast(message);
            if (log) onLog(log);
            void reload();
          }}
        />
      )}
    </section>
  );
}

function SectionBody({ section: s, data: d, onChange }: { section: Section; data: Data | undefined; onChange: (row: ItemRow, to: string | boolean) => void }) {
  if (!d || d.error) return <p className="dash-error">이 칸을 불러오지 못했어요. 새로 고쳐 보세요.</p>;
  if (s.type === 'trend' && d.days) {
    const max = Math.max(1, ...d.days.map((x) => x.value));
    const total = d.days.reduce((a, x) => a + x.value, 0);
    if (total === 0) return <p className="dash-note">최근 {d.days.length}일 동안 아직 없어요. 쌓이기 시작하면 날마다 막대로 보여 줘요.</p>;
    return (
      <>
        <p style={{ margin: 0 }}>
          <span className="dash-bigNumber">{num(total)}{s.unit}</span> <span className="dash-muted">최근 {d.days.length}일</span>
        </p>
        <div className="dash-chart" role="img" aria-label={`${s.title}: 최근 ${d.days.length}일 동안 ${num(total)}${s.unit ?? ''}`}>
          {d.days.map((x) => (
            <div className="dash-barSlot" key={x.day} title={`${dayLabel(x.day)}: ${num(x.value)}${s.unit ?? ''}`}>
              <div className="dash-bar" style={{ height: `${(x.value / max) * 100}%` }} />
            </div>
          ))}
        </div>
        <div className="dash-chartAxis" aria-hidden>
          <span>{dayLabel(d.days[0].day)}</span>
          <span>오늘</span>
        </div>
        <details>
          <summary className="dash-btn dash-quiet">날짜별 숫자 보기</summary>
          <ul className="dash-list">
            {d.days.map((x) => (
              <li key={x.day}>
                <span>{dayLabel(x.day)}</span>
                <span>{num(x.value)}{s.unit}</span>
              </li>
            ))}
          </ul>
        </details>
      </>
    );
  }
  if (s.type === 'breakdown' && d.items) {
    const max = Math.max(1, ...d.items.map((x) => x.count));
    if (d.items.length === 0) return <p className="dash-note">아직 항목이 없어요. 앱에서 저장하면 {colName(s, s.column ?? '')}별로 나눠 보여 줘요.</p>;
    return (
      <ul className="dash-bars">
        {d.items.map((x, i) => (
          <li key={i}>
            <span className="dash-barLabel">{show(x.label)}</span>
            <span className="dash-hbar" aria-hidden>
              <span style={{ width: `${(x.count / max) * 100}%` }} />
            </span>
            <span>{num(x.count)}개</span>
          </li>
        ))}
        {d.more && <li className="dash-note">그 밖의 값도 있어요.</li>}
      </ul>
    );
  }
  if ((s.type === 'list' || s.type === 'action') && d.rows) {
    const cols = s.columns ?? [];
    if (d.rows.length === 0) {
      return <p className="dash-note">{s.filter ? '지금은 해당하는 항목이 없어요.' : '아직 항목이 없어요. 앱을 쓰는 사람이 저장하면 여기에 모여요.'}</p>;
    }
    return (
      <>
        <p className="dash-note">
          {d.total !== undefined && d.total > d.rows.length ? `${num(d.total)}개 중 ${d.rows.length}개를 보여 줘요.` : `${d.rows.length}개`}
        </p>
        {s.type === 'action' && d.readOnly && (
          <p className="dash-why dash-whyOff">이 앱은 이 값을 앱 안의 규칙에 따라서만 바꾸게 되어 있어요. 지금은 앱에서 바꿔 주세요. 여기서는 볼 수만 있어요.</p>
        )}
        <ul className="dash-rows">
          {d.rows.map((row, i) => (
            <li key={row.id ?? `r${i}`} className="dash-itemRow">
              <span className="dash-itemCells">
                {cols.map((c) => (
                  <span className="dash-cell" key={c}>
                    <small>{colName(s, c)}</small>
                    <span>
                      <CellValue value={row.values[c]} />
                    </span>
                  </span>
                ))}
                {s.type === 'action' && (
                  <span className="dash-cell">
                    <small>{colName(s, s.column ?? '')}</small>
                    <span><b>{show(row.values[s.column ?? ''])}</b></span>
                  </span>
                )}
              </span>
              {s.type === 'action' && !d.readOnly && row.id && d.choices && (
                <ActionPicker current={row.values[s.column ?? '']} choices={d.choices} label={`${colName(s, s.column ?? '')} 바꾸기`} onPick={(to) => onChange(row, to)} />
              )}
            </li>
          ))}
        </ul>
      </>
    );
  }
  return <p className="dash-note">보여 줄 내용이 없어요.</p>;
}

function ActionPicker({ current, choices, label, onPick }: { current: Cell; choices: (string | boolean)[]; label: string; onPick: (to: string | boolean) => void }) {
  const options = choices.filter((c) => c !== current);
  const [to, setTo] = useState<string>(options.length ? String(options[0]) : '');
  if (options.length === 0) return null;
  // After the value changes the options change too: a pick no longer offered falls back to the first option.
  const value = options.some((c) => String(c) === to) ? to : String(options[0]);
  const pick = () => {
    const chosen = options.find((c) => String(c) === value);
    if (chosen !== undefined) onPick(chosen);
  };
  if (typeof choices[0] === 'boolean') {
    return (
      <button className="dash-btn" onClick={() => onPick(!(current === true))}>
        {current === true ? '아니요로 바꾸기' : '예로 바꾸기'}
      </button>
    );
  }
  return (
    <span className="dash-actions">
      <select className="dash-input dash-select" aria-label={label} value={value} onChange={(e) => setTo(e.target.value)}>
        {options.map((c) => (
          <option key={String(c)} value={String(c)}>
            {show(c)}
          </option>
        ))}
      </select>
      <button className="dash-btn" onClick={pick}>바꾸기</button>
    </span>
  );
}

function ChangeDialog({
  slug,
  change,
  onClose,
  onDone,
}: {
  slug: string;
  change: { section: Section; row: ItemRow; to: string | boolean };
  onClose: () => void;
  onDone: (message: string, log: LogEntry[] | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { section: s, row, to } = change;
  const column = s.column ?? '';
  const from = row.values[column];
  const itemName = (s.columns ?? []).map((c) => show(row.values[c])).filter((t) => t !== '(비어 있음)')[0];

  async function run() {
    setBusy(true);
    setError(null);
    const res = await postJson<{ message: string; log: LogEntry[] | null; logSaved: boolean }>(`/api/projects/${slug}/app-data/row`, {
      action: 'update',
      table: s.table,
      id: row.id,
      changes: [{ column, value: to, expect: from }],
    });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    onDone(res.data.logSaved ? res.data.message : `${res.data.message} 다만 바꾼 기록은 남기지 못했어요.`, res.data.log);
  }

  return (
    <Dialog open onClose={onClose} labelledBy="chg-h">
      <h2 id="chg-h">이렇게 바꿀까요?</h2>
      <ul className="dash-changes">
        <li>
          {itemName ? `‘${itemName}’ 항목의 ` : '이 항목의 '}
          {colName(s, column)}: “{show(from)}” → “{show(to)}”
        </li>
      </ul>
      <p className="dash-note">앱에서 이 항목을 다시 불러오면 바뀐 값이 보여요. 저장하면 되돌리는 기능은 없어요. 그 사이에 이 항목이 바뀌었다면 아무것도 바꾸지 않아요.</p>
      {error && <p className="dash-error" role="alert">{error}</p>}
      <div className="dash-actions">
        <button className="dash-btn dash-primary" onClick={run} disabled={busy}>{busy ? '바꾸는 중이에요…' : '바꾸기'}</button>
        <button className="dash-btn" onClick={onClose} disabled={busy}>취소</button>
      </div>
    </Dialog>
  );
}

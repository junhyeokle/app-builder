'use client';

import { useEffect, useMemo, useState } from 'react';
import { highlight, languageFor, toLines, TOKEN_CSS } from './highlight';
import { Icon } from './icons';
import { useResizable } from './use-resizable';

type CodeFile = { path: string; content: string };

/**
 * V0.3: shows the source the generator actually wrote.
 *
 * Closed by default - the platform is for people who do not read code, and
 * the mockup deliberately keeps this shut so the app and the conversation
 * are what a first-time user sees. It matters anyway for the people who DO
 * want to check what was produced, and it is the only place the result is
 * inspectable without opening a terminal.
 *
 * Refetches when `version` changes (bumped on every successful modification)
 * so the panel does not keep showing pre-modification source.
 */
export function CodePanel({
  slug,
  version,
  onClose,
}: {
  slug: string;
  version: number;
  onClose: () => void;
}) {
  // Both results are tagged with the slug+version they belong to, so a stale
  // result is simply not displayed. The obvious alternative - clearing the
  // state at the top of the effect - is a synchronous setState inside an
  // effect body, which triggers a second render pass on every refetch.
  const key = `${slug}:${version}`;
  const [loaded, setLoaded] = useState<{ key: string; files: CodeFile[] } | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  // The file list used to be a fixed 206px, which left too little room for
  // the code itself whenever the preview was open as well. It is narrower by
  // default and draggable, and it can be collapsed outright.
  const [treeOpen, setTreeOpen] = useState(true);
  const tree = useResizable({ initial: 176, min: 120, max: 360, edge: 'right' });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/projects/${slug}/code`);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setFailed({ key, message: data.error || '코드를 불러오지 못했어요.' });
          return;
        }
        setLoaded({ key, files: data.files ?? [] });
      } catch {
        if (!cancelled) setFailed({ key, message: '코드를 불러오지 못했어요.' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key, slug]);

  const files = loaded?.key === key ? loaded.files : null;
  const error = failed?.key === key ? failed.message : null;

  // Derived rather than corrected in an effect: whatever the user last
  // clicked, if it is gone after a refetch the first file wins. The route
  // sorts a screen first, so that is not scaffold.
  const current = files?.find((f) => f.path === selected) ?? files?.[0] ?? null;

  // Highlighting a whole file is not free, and this component re-renders on
  // every panel drag.
  const lines = useMemo(
    () => (current ? toLines(highlight(current.content, languageFor(current.path))) : []),
    [current]
  );

  return (
    <section
      className={`code-panel ${expanded ? 'panel-expanded' : ''}`}
      // Inline flex for the same reason as the drag handle: these must not
      // depend on globals.css reaching the browser.
      style={
        expanded
          ? undefined
          : { display: 'flex', flexDirection: 'column', flex: '1 1 0%', minWidth: 0, minHeight: 0 }
      }
    >
      <header className="panel-header">
        <div className="panel-title">
          <Icon name="code" size={17} />
          <h2>코드</h2>
        </div>
        <div className="panel-tools">
          {/* First in the row: it is the only control here that produces
              something, and the icon-only buttons after it only change how
              the panel is displayed. Rendered unconditionally - the panel
              itself only exists once there are files to show. */}
          <a
            className="panel-download"
            href={`/api/projects/${slug}/download`}
            download
            title="이 앱의 소스 코드 전체를 zip 파일로 내려받습니다."
          >
            <Icon name="download" size={14} />
            zip으로 받기
          </a>
          <button
            className="icon-button"
            aria-label={treeOpen ? '파일 목록 접기' : '파일 목록 펼치기'}
            title={treeOpen ? '파일 목록 접기' : '파일 목록 펼치기'}
            aria-pressed={treeOpen}
            onClick={() => setTreeOpen((v) => !v)}
          >
            <Icon name="grid" size={16} />
          </button>
          <button
            className="icon-button"
            aria-label={expanded ? '코드 패널 축소' : '코드 패널 확대'}
            onClick={() => setExpanded((v) => !v)}
          >
            <Icon name="expand" size={17} />
          </button>
          <button className="icon-button" aria-label="코드 패널 닫기" onClick={onClose}>
            <Icon name="x" size={18} />
          </button>
        </div>
      </header>

      {error ? (
        <div className="code-status">{error}</div>
      ) : files === null ? (
        <div className="code-status">코드를 불러오고 있어요...</div>
      ) : files.length === 0 ? (
        <div className="code-status">아직 생성된 코드가 없습니다.</div>
      ) : (
        <div
          className="code-body"
          style={{ display: 'flex', flex: '1 1 0%', minHeight: 0, minWidth: 0, overflow: 'hidden' }}
        >
          {treeOpen && (
            <>
              <div
                className="file-tree"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  flex: `0 0 ${tree.width}px`,
                  width: tree.width,
                  minWidth: 0,
                  overflowY: 'auto',
                  padding: '8px 6px',
                  background: '#25262b',
                }}
              >
                {files.map((f) => (
                  <button
                    key={f.path}
                    className={f.path === current?.path ? 'selected' : ''}
                    onClick={() => setSelected(f.path)}
                    title={f.path}
                    style={{
                      overflow: 'hidden',
                      padding: '7px 9px',
                      border: 0,
                      borderRadius: 6,
                      color: f.path === current?.path ? '#fff' : '#a7a6ae',
                      background: f.path === current?.path ? '#3b3a63' : 'transparent',
                      font: '11px ui-monospace, SFMono-Regular, Menlo, monospace',
                      textAlign: 'left',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      // Truncates from the LEFT, so a long path keeps its
                      // filename visible instead of its directory prefix.
                      direction: 'rtl',
                      cursor: 'pointer',
                    }}
                  >
                    {f.path}
                  </button>
                ))}
              </div>
              <div
                {...tree.handleProps}
                className="drag-handle on-dark"
                style={{
                  ...tree.handleProps.style,
                  background:
                    'linear-gradient(to right, #25262b 3px, #4a4b53 3px, #4a4b53 5px, #202126 5px)',
                }}
                aria-label="파일 목록 너비 조절"
              />
            </>
          )}
          {/* Soft-wrapped, one element per source line.
              Horizontal scrolling hid the end of every long line behind an
              overlay scrollbar, and plain wrapping destroyed the indentation
              that carries a file's structure. Per-line elements give both: a
              hanging indent so a wrapped continuation is visibly a
              continuation, and a line-number gutter. Nothing is ever cut off
              at the right edge. */}
          <div
            className="code-view"
            style={{
              overflowY: 'auto',
              overflowX: 'hidden',
              flex: '1 1 0%',
              minWidth: 0,
              padding: '14px 0',
              color: '#d7dae0',
              background: '#1e1f25',
              font: '12.5px/1.75 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              tabSize: 2,
            }}
          >
            <style>{TOKEN_CSS}</style>
            {lines.map((line, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'flex-start' }}>
                <span
                  style={{
                    flex: '0 0 auto',
                    width: 44,
                    paddingRight: 12,
                    color: '#565a6b',
                    textAlign: 'right',
                    userSelect: 'none',
                  }}
                >
                  {i + 1}
                </span>
                <span
                  style={{
                    flex: '1 1 auto',
                    minWidth: 0,
                    paddingRight: 16,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    // Hanging indent: the first line sits flush, wrapped
                    // continuations are pushed in so they read as the same
                    // statement rather than as a new one.
                    paddingLeft: '2.4em',
                    textIndent: '-2.4em',
                  }}
                  // Prism's output, derived from source this server read off
                  // disk - not from user input or anything a request shapes.
                  dangerouslySetInnerHTML={{ __html: line || '&nbsp;' }}
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

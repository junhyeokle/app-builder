'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { statusInfo, TONE_STYLE } from '@/lib/status-labels';

type ChatMessage = { role: 'user' | 'ai'; text: string };

// What POST /api/projects/[slug]/chat can return. Previously this was the
// implicit `any` from res.json(); naming it means a route change that drops a
// field shows up here instead of as undefined at runtime.
type ChatResponse = {
  type?: 'question' | 'spec' | 'modified' | 'declined' | 'rolled_back' | 'unsupported';
  question?: string;
  message?: string;
  note?: string;
  appName?: string;
  spec?: { appName?: string };
  generateOk?: boolean;
  previewVersion?: number;
  error?: string;
};

type Project = {
  slug: string;
  app_name: string | null;
  status: string;
  mode: string;
  apk_url: string | null;
  spec: unknown;
  messages: ChatMessage[];
  preview_version: number;
};

function StatusBadge({ status }: { status: string }) {
  const info = statusInfo(status);
  const tone = TONE_STYLE[info.tone];
  return (
    <span
      className="inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium"
      style={{ background: tone.bg, color: tone.color }}
    >
      {info.label}
    </span>
  );
}

function Avatar({ role }: { role: 'user' | 'ai' }) {
  if (role === 'ai') {
    return (
      <div
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
        style={{ background: 'linear-gradient(135deg, var(--primary), var(--primary-hover))' }}
      >
        ✦
      </div>
    );
  }
  return (
    <div
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
      style={{ background: 'var(--surface-muted)', color: 'var(--text-muted)' }}
    >
      나
    </div>
  );
}

// Stage strings written by analyze.js/freeform-analyze.js while still just
// conversing (no files written yet) - anything else (generate.js/
// freeform.js/modify.js's stages, or freeform-analyze.js's finalize handoff
// message) means real generation has actually begun.
const CONVERSATIONAL_STAGES = new Set(['생각하고 있어요...', '대화를 이어가고 있어요...']);

function TypingDots() {
  return (
    <div className="flex items-center gap-1 px-1">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-1.5 w-1.5 animate-bounce rounded-full"
          style={{ background: 'var(--text-muted)', animationDelay: `${i * 0.12}s` }}
        />
      ))}
    </div>
  );
}

export function ProjectWorkspace({ initialProject }: { initialProject: Project }) {
  const [project, setProject] = useState(initialProject);
  const [messages, setMessages] = useState<ChatMessage[]>(initialProject.messages ?? []);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [buildingApk, setBuildingApk] = useState(false);
  const [progressStage, setProgressStage] = useState<string | null>(null);
  // True once the CURRENT request's progress stage indicates real code
  // generation has started (as opposed to still gathering requirements) -
  // this is what actually drives the landing -> split-view transition, not
  // "a message was sent" (see isLanding below). Reset at the start of every
  // send; a plain clarifying-question turn never flips it.
  const [buildStarted, setBuildStarted] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, busy]);

  // While a chat request is in flight (can take anywhere from a few seconds
  // to a couple minutes for freeform), poll for a human-readable stage
  // string instead of showing one undifferentiated spinner the whole time -
  // see generator/lib/progress.js.
  useEffect(() => {
    if (!busy) return;
    const supabaseSlug = project.slug;
    const interval = setInterval(async () => {
      const res = await fetch(`/api/projects/${supabaseSlug}/progress`);
      if (!res.ok) return;
      const data = await res.json();
      const stage = data.progress_stage ?? null;
      setProgressStage(stage);
      if (stage && !CONVERSATIONAL_STAGES.has(stage)) setBuildStarted(true);
    }, 1200);
    return () => clearInterval(interval);
  }, [busy, project.slug]);

  // While an APK build is running, poll this project's row for completion
  // (build-apk-and-record.js writes status/apk_url directly to the DB once
  // the EAS build finishes - this request can't stay open that long).
  useEffect(() => {
    if (!buildingApk) return;
    const supabase = createClient();
    const interval = setInterval(async () => {
      const { data } = await supabase.from('platform_projects').select('*').eq('slug', project.slug).single();
      if (data && data.status !== 'building_apk') {
        setProject(data);
        setBuildingApk(false);
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [buildingApk, project.slug]);

  async function sendMessage() {
    const text = input.trim();
    if (!text || busy) return;
    setMessages((m) => [...m, { role: 'user', text }]);
    setInput('');
    if (inputRef.current) inputRef.current.style.height = 'auto';
    setBusy(true);
    setBuildStarted(false);

    // Everything from here is wrapped: res.json() used to run BEFORE
    // setBusy(false) with no catch, so any non-JSON response (a 500 HTML
    // error page) or a dropped connection threw and left busy stuck true
    // forever - spinner spinning, input disabled, only a reload to escape.
    // The finally clause is the actual fix; the catch just says something
    // useful instead of failing silently.
    let result: ChatResponse = {};
    try {
      const res = await fetch(`/api/projects/${project.slug}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text }),
      });
      result = await res.json();
    } catch {
      setMessages((m) => [
        ...m,
        { role: 'ai', text: '서버와 연결이 끊겼어요. 잠시 후 다시 시도해주세요. (방금 보낸 내용은 반영되지 않았어요)' },
      ]);
      return;
    } finally {
      setBusy(false);
      setProgressStage(null);
    }

    // Each of these falls back rather than pushing `undefined` as message
    // text: typing the response surfaced that they all assumed the field was
    // present, and an absent one would have rendered an empty bubble.
    if (result.type === 'question') {
      setMessages((m) => [...m, { role: 'ai', text: result.question ?? '(응답을 받지 못했어요)' }]);
      setProject((p) => ({ ...p, status: 'chatting' }));
    } else if (result.type === 'spec') {
      setMessages((m) => [
        ...m,
        { role: 'ai', text: result.note || (result.generateOk ? '앱이 생성됐습니다.' : '생성 중 오류가 발생했습니다.') },
      ]);
      setProject((p) => ({ ...p, app_name: result.appName ?? result.spec?.appName ?? p.app_name, status: result.generateOk ? 'ready' : 'failed' }));
    } else if (result.type === 'modified') {
      // V0.2: successful modification - bump preview_version so the iframe's
      // cache-busting query param changes and it reloads the rebuilt export.
      setMessages((m) => [...m, { role: 'ai', text: result.note ?? '수정이 적용됐습니다.' }]);
      setProject((p) => ({ ...p, preview_version: result.previewVersion ?? p.preview_version + 1 }));
    } else if (result.type === 'declined' || result.type === 'rolled_back' || result.type === 'unsupported') {
      setMessages((m) => [...m, { role: 'ai', text: result.message ?? '요청을 처리하지 못했어요.' }]);
    } else if (result.error) {
      setMessages((m) => [...m, { role: 'ai', text: `오류: ${result.error}` }]);
    }
  }

  async function requestApk() {
    setBuildingApk(true);
    setProject((p) => ({ ...p, status: 'building_apk' }));
    try {
      const res = await fetch(`/api/projects/${project.slug}/apk`, { method: 'POST' });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      // Same failure mode as sendMessage had: without this the UI sits on
      // "APK 빌드 중..." forever even though nothing was ever started.
      setBuildingApk(false);
      setProject((p) => ({ ...p, status: 'ready' }));
      setMessages((m) => [
        ...m,
        { role: 'ai', text: 'APK 빌드를 시작하지 못했어요. 잠시 후 다시 시도해주세요.' },
      ]);
    }
  }

  const isReady = project.status === 'ready' || project.status === 'ready_with_apk';
  // V0.2: a ready project can be modified via chat (generator/modify.js),
  // so it's no longer locked. Only genuinely unmodifiable states are: no
  // working app to modify (failed), or a build in progress (building_apk/
  // apk_failed - avoid racing a concurrent APK build with a code change).
  const isBlocked = ['failed', 'building_apk', 'apk_failed'].includes(project.status);
  // Show a plain chat-only landing (like a GPT/Claude/Gemini conversation)
  // for as long as the project is still just a conversation with nothing
  // built yet. This stays true across multiple clarifying-question turns -
  // the transition to split view happens when real generation actually
  // starts (buildStarted, derived from the polled progress stage), not on
  // the first message sent, since most first messages just trigger another
  // question, not a build.
  const isLanding = project.status === 'chatting' && !buildStarted;
  // No backend ever persists a 'generating' status (it doesn't need to -
  // every pipeline run is a single synchronous request/response); this is
  // purely a frontend-derived signal for "a build is actively running right
  // now", used to drive the preview panel's in-progress state.
  const isGeneratingNow = busy && buildStarted;

  const composer = (
    <div
      className="flex items-end gap-2 rounded-2xl border px-3 py-2 transition focus-within:ring-2"
      style={{ borderColor: 'var(--border)', background: 'var(--surface-muted)' }}
    >
      <textarea
        ref={inputRef}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendMessage();
          }
        }}
        placeholder={
          isReady
            ? '수정할 부분을 설명해주세요...'
            : project.mode === 'freeform'
            ? '만들고 싶은 앱을 자유롭게 설명해주세요...'
            : '만들고 싶은 앱을 설명해주세요...'
        }
        rows={1}
        autoFocus
        className="max-h-32 flex-1 resize-none overflow-y-auto bg-transparent text-sm outline-none"
        style={{ height: 'auto' }}
        onInput={(e) => {
          const el = e.currentTarget;
          el.style.height = 'auto';
          el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
        }}
        disabled={busy || isBlocked}
      />
      <button
        type="submit"
        disabled={busy || isBlocked || !input.trim()}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition disabled:opacity-30"
        style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
        aria-label="전송"
      >
        ↑
      </button>
    </div>
  );

  // Shared between the landing (once a conversation has started) and the
  // split-view sidebar - same thread rendering either way, just a different
  // surrounding container/width.
  const messageThread = (
    <>
      {messages.map((m, i) => (
        <div
          key={i}
          className="mb-1 rounded-xl px-3 py-2.5"
          style={m.role === 'user' ? { background: 'var(--surface-muted)' } : undefined}
        >
          <div className="mb-1 flex items-center gap-1.5">
            <Avatar role={m.role} />
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              {m.role === 'user' ? '나' : 'App Builder'}
            </span>
          </div>
          <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed">{m.text}</p>
        </div>
      ))}
      {busy && (
        <div className="rounded-xl px-3 py-2.5">
          <div className="mb-1 flex items-center gap-1.5">
            <Avatar role="ai" />
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              App Builder
            </span>
          </div>
          <div className="flex items-center gap-2">
            <TypingDots />
            {progressStage && (
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {progressStage}
              </span>
            )}
          </div>
        </div>
      )}
      <div ref={bottomRef} />
    </>
  );

  if (isLanding) {
    const landingHeader = (
      <header className="flex items-center gap-3 px-5 py-3">
        <Link
          href="/projects"
          className="flex items-center gap-1 text-sm transition hover:opacity-70"
          style={{ color: 'var(--text-muted)' }}
        >
          ← 내 프로젝트
        </Link>
      </header>
    );

    // Nothing said yet - a "new conversation" hero, input vertically
    // centered like opening a fresh GPT/Claude/Gemini chat.
    if (messages.length === 0) {
      return (
        <div className="flex h-screen flex-col" style={{ background: 'var(--background)' }}>
          {landingHeader}
          <div className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-6 px-4 pb-24">
            <div
              className="flex h-12 w-12 items-center justify-center rounded-2xl text-lg font-bold text-white"
              style={{ background: 'linear-gradient(135deg, var(--primary), var(--primary-hover))' }}
            >
              ✦
            </div>
            <div className="text-center">
              <h1 className="text-xl font-semibold">{project.app_name || '새 프로젝트'}</h1>
              <p className="mt-1.5 text-sm" style={{ color: 'var(--text-muted)' }}>
                {project.mode === 'freeform'
                  ? '어떤 앱을 만들고 싶으신가요? 자유롭게 설명해주세요.'
                  : '어떤 앱을 만들고 싶으신가요? 같이 구체화해봐요.'}
              </p>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage();
              }}
              className="w-full"
            >
              {composer}
            </form>
          </div>
        </div>
      );
    }

    // Conversation under way but nothing built yet - a normal top-anchored
    // chat thread with the composer pinned to the bottom, same as any other
    // LLM chat UI - not stuck in the vertical center anymore.
    return (
      <div className="flex h-screen flex-col" style={{ background: 'var(--background)' }}>
        {landingHeader}
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col px-4">
          <div className="flex-1 overflow-y-auto py-4">{messageThread}</div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="pb-6"
          >
            {composer}
            <p className="mt-1.5 px-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Shift+Enter로 줄바꿈
            </p>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col" style={{ background: 'var(--background)' }}>
      <header
        className="flex items-center gap-3 border-b px-5 py-3"
        style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}
      >
        <Link
          href="/projects"
          className="flex items-center gap-1 text-sm transition hover:opacity-70"
          style={{ color: 'var(--text-muted)' }}
        >
          ← 내 프로젝트
        </Link>
        <span style={{ color: 'var(--border)' }}>|</span>
        <span className="truncate font-medium">{project.app_name || project.slug}</span>
        {project.mode === 'freeform' && (
          <span
            className="rounded-full px-2 py-0.5 text-[11px] font-medium"
            style={{ background: 'var(--accent-blue-bg)', color: 'var(--primary)' }}
          >
            ✦ 프리폼
          </span>
        )}
        <StatusBadge status={project.status} />
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-[1400px] flex-1 gap-4 p-4">
        {/* Chat: sub panel - narrower, GPT/Claude-style thread (no bubbles,
            full-width turn blocks) instead of a messenger-style layout. */}
        <div className="flex w-[380px] shrink-0 flex-col rounded-2xl border shadow-sm" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="flex-1 overflow-y-auto px-3 py-4">{messageThread}</div>

          {isBlocked && (
            <div
              className="border-t px-3.5 py-2.5 text-xs"
              style={{ borderColor: 'var(--border)', background: 'var(--accent-red-bg)', color: 'var(--accent-red)' }}
            >
              {project.status === 'failed'
                ? '생성에 실패해서 수정할 대상이 없습니다. 새 프로젝트로 다시 설명해주세요.'
                : 'APK 빌드가 진행 중이라 지금은 수정할 수 없습니다. 끝나면 다시 시도해주세요.'}
            </div>
          )}
          {isReady && !isBlocked && messages.length > 0 && messages[messages.length - 1].role !== 'ai' && (
            <div
              className="border-t px-3.5 py-2.5 text-xs"
              style={{ borderColor: 'var(--border)', background: 'var(--accent-blue-bg)', color: 'var(--primary)' }}
            >
              더 고치고 싶은 부분을 편하게 말씀해주세요.
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="border-t p-3"
            style={{ borderColor: 'var(--border)' }}
          >
            {composer}
            <p className="mt-1.5 px-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Shift+Enter로 줄바꿈
            </p>
          </form>
        </div>

        {/* Preview: main panel - takes the remaining, larger share of the screen. */}
        <div
          className="flex flex-1 flex-col rounded-2xl border shadow-sm"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between border-b px-4 py-3" style={{ borderColor: 'var(--border)' }}>
            <span className="text-sm font-medium" style={{ color: 'var(--text-muted)' }}>
              프리뷰
            </span>
            {isReady && (
              <button
                onClick={requestApk}
                disabled={buildingApk}
                className="rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:opacity-50"
                style={{ background: 'var(--accent-green)', color: 'white' }}
              >
                {buildingApk ? 'APK 빌드 중...' : project.apk_url ? 'APK 다시 받기' : '📦 APK 다운로드'}
              </button>
            )}
          </div>

          {project.apk_url && (
            <a
              href={project.apk_url}
              className="mx-4 mt-3 block truncate rounded-lg px-3 py-2 text-center text-xs"
              style={{ background: 'var(--accent-green-bg)', color: 'var(--accent-green)' }}
            >
              APK 다운로드: {project.apk_url}
            </a>
          )}

          <div className="flex flex-1 items-center justify-center overflow-hidden p-6">
            {isReady ? (
              <div
                className="flex h-full w-full max-w-[440px] flex-col overflow-hidden rounded-[2.25rem] border-[8px] shadow-lg"
                style={{ borderColor: 'var(--foreground)', background: 'var(--surface)' }}
              >
                <div className="flex justify-center py-1.5" style={{ background: 'var(--foreground)' }}>
                  <div className="h-1 w-16 rounded-full" style={{ background: 'var(--background)' }} />
                </div>
                <iframe
                  src={`/preview/${project.slug}?v=${project.preview_version}`}
                  className="h-full w-full flex-1 border-0"
                />
              </div>
            ) : (
              <div className="flex flex-col items-center gap-3 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
                {isGeneratingNow && <TypingDots />}
                <span>
                  {isGeneratingNow
                    ? progressStage || '코드 생성 + 빌드 검증 중입니다 (몇십 초 정도 걸려요)...'
                    : project.status === 'failed'
                    ? '생성에 실패했습니다. 왼쪽 채팅 메시지를 확인해주세요.'
                    : '앱이 생성되면 여기에 프리뷰가 표시됩니다.'}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

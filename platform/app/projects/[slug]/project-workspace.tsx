'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { CodePanel } from './code-panel';
import { DevicePanel, DeviceUnavailablePanel, type IssuedDevice, type PublicDeviceFeed } from './device-panel';
import { DEFAULT_DEVICE, outerSize } from './devices';
import { Icon } from './icons';
import { ModelPicker, useModelChoice } from './model-picker';
import { useElementSize, useSplitPane } from './use-resizable';
import type { ListCursor } from './project-list';
import { WorkspaceSidebar, type SidebarProject } from './workspace-sidebar';
import { setLeaveGuard } from './leave-guard';
import { ModeSwitch } from './mode-switch';
import { SheetPanel } from './sheet-panel';
import { ChatText } from './chat-text';
import type { DesignSheet, Mood } from '@/lib/design-sheet';

// What the app will not do, told before the build (generator/lib/core-gaps.js),
// and the answers offered when one of them makes it another kind of app.
type CoreGap = {
  feature: string;
  whyMissing: string;
  whatYouGetInstead: string;
  productChange: 'different_product' | 'reduced';
  confirmedByUser?: boolean;
};
type GapChoice = { id: string; label: string; reply: string };

// `model`: the generation model that produced an ai message, when one did.
// `detail`: a failed turn's "자세히" (the last lines of the real error, while
// the platform is in development - lib/user-errors.ts).
type ChatMessage = { role: 'user' | 'ai'; text: string; model?: string; coreGaps?: CoreGap[]; gapChoices?: GapChoice[]; gapResolved?: string; detail?: string };

// A turn refused because the project is locked (lib/generator-runs.ts lockRefusal).
type LockInfo = { since: string; unlockable: boolean };

// What POST /api/projects/[slug]/chat can return. Previously this was the
// implicit `any` from res.json(); naming it means a route change that drops a
// field shows up here instead of as undefined at runtime.
type ChatResponse = {
  type?:
    | 'question'
    | 'plan'
    | 'spec'
    | 'modified'
    | 'declined'
    | 'rolled_back'
    | 'unsupported'
    | 'failed'
    | 'cancelled';
  question?: string;
  coreGaps?: CoreGap[];
  gapChoices?: GapChoice[];
  /** The button this turn consumed (the old confirmation is then closed). */
  gapChoiceUsed?: string;
  /** A question's project status ('planned' when a design sheet stays on screen). */
  status?: string;
  /** A plan turn: the design sheet and its version. */
  sheet?: DesignSheet;
  sheetVersion?: number;
  message?: string;
  note?: string;
  appName?: string;
  generateOk?: boolean;
  previewVersion?: number;
  error?: string;
  /** A failed turn's "자세히". */
  detail?: string;
  /** A refusal because the project is locked: since when, and whether "잠금 풀기" is offered. */
  lock?: LockInfo;
  /** The generation model that served this turn (null for a plain question). */
  model?: string | null;
  /** A finished device app: its payload contract (public) ... */
  deviceFeed?: PublicDeviceFeed;
  /** ... and its device, issued now (key and code shown once) or why not. */
  device?: { issued?: IssuedDevice; issue?: string; message?: string; reason?: string } | null;
};

type Project = {
  slug: string;
  app_name: string | null;
  status: string;
  mode: string;
  apk_url: string | null;
  messages: ChatMessage[];
  preview_version: number;
};

// Stage strings written by analyze.js/freeform-analyze.js while still just
// conversing (no files written yet) - anything else (generate.js/
// freeform.js/modify.js's stages, or freeform-analyze.js's finalize handoff
// message) means real generation has actually begun.
const CONVERSATIONAL_STAGES = new Set(['생각하고 있어요...', '대화를 이어가고 있어요...', '설계서를 정리하고 있어요...']);

// The design sheet's own statuses: 'planned' (made, not built), or 'failed'
// after a build from it failed - either way the sheet is what gets built next.
const SHEET_STATUSES = ['planned', 'failed'];
const BUILD_REQUEST_TEXT = '설계서대로 만들어 주세요.';

const EXAMPLES = ['음반 감상 기록 앱', '동아리 출석부', '냉장고 재료 관리'];

// How long to wait for the chat response after the server stopped a run
// (longer than lib/generator-runs.ts KILL_GRACE_MS).
const CANCEL_RESPONSE_WAIT_MS = 30_000;

// Index of the newest confirmation whose buttons are still open, or -1. It
// stays open across typed messages and reloads (the messages are stored with
// it) until a button closes it - only a button is consent.
function openGapIndex(list: ChatMessage[]): number {
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m.role === 'ai' && m.gapChoices?.length) return m.gapResolved ? -1 : i;
  }
  return -1;
}

function withGapResolved(list: ChatMessage[], used: string | undefined): ChatMessage[] {
  const i = used ? openGapIndex(list) : -1;
  return i < 0 ? list : list.map((m, n) => (n === i ? { ...m, gapResolved: used } : m));
}

// An old confirmation message: what the user answered.
function resolvedChoice(m: ChatMessage, isOpen: boolean): string | undefined {
  if (!m.gapChoices?.length || isOpen) return undefined;
  const picked = m.gapChoices.find((c) => c.id === m.gapResolved);
  return picked ? `선택함 · ${picked.label}` : '이후 대화로 이어갔어요';
}

// The warning shown ABOVE a message: a gap that turns the app into another
// kind of app (not yet confirmed) stands out as its own block; reduced gaps,
// and ones the user already confirmed, are one compact list.
function CoreGapBlock({ gaps, resolved }: { gaps: CoreGap[]; resolved?: string }) {
  const warnings = gaps.filter((g) => g.productChange === 'different_product' && !g.confirmedByUser);
  const listed = gaps.filter((g) => !warnings.includes(g));
  return (
    <>
      {warnings.length > 0 && (
        <div className={resolved ? 'gap-warning gap-warning-resolved' : 'gap-warning'} role="note">
          <strong>말씀하신 앱과 다른 종류의 앱이 돼요</strong>
          {resolved && <em>{resolved}</em>}
          {warnings.map((g, n) => (
            <div className="gap-warning-item" key={n}>
              <b>{g.feature}</b>
              <span>{g.whyMissing}</span>
              <span>{g.whatYouGetInstead}</span>
            </div>
          ))}
        </div>
      )}
      {listed.length > 0 && (
        <div className="gap-list">
          <strong>아직 지원하지 않아서 달라지는 점</strong>
          <ul>
            {listed.map((g, n) => (
              <li key={n}>
                <b>{g.feature}</b> · {g.whatYouGetInstead}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function ProjectWorkspace({
  initialProject,
  projects,
  moreAfter,
  accountLabel,
  storedModel,
  userKey,
  deviceFeed: initialDeviceFeed,
  deviceUnavailable = null,
  sheet: initialSheet,
  moods,
  kitPreview,
  apkFailure = null,
  initialDraft = '',
}: {
  initialProject: Project;
  projects: SidebarProject[];
  /** Where the sidebar's "더 보기" continues, or null when no older projects exist. */
  moreAfter: ListCursor | null;
  accountLabel: string;
  /** platform_projects.generation_model, or null (unset, or the column does not exist yet). */
  storedModel: string | null;
  /** The signed-in user's id, to remember their last model choice in this browser. */
  userKey: string;
  /** The app's device feed (payload contract etc.), or null for an app without one. */
  deviceFeed: PublicDeviceFeed | null;
  /** A device app whose feed cannot be read now: why (the panel shows it instead). */
  deviceUnavailable?: string | null;
  /** The design sheet (설계서) and its version, when the project has one. */
  sheet: { sheet: DesignSheet; version: number } | null;
  /** The moods the sheet offers. */
  moods: Mood[];
  /** The static kit preview's path, when it exists. */
  kitPreview: string | null;
  /** Why the last APK build failed (lib/user-errors.ts), while the status is 'apk_failed'. */
  apkFailure?: { message: string; detail?: string } | null;
  /** Text to put in the chat box on open (the page's `?ask=`), not sent. */
  initialDraft?: string;
}) {
  const [project, setProject] = useState(initialProject);
  const router = useRouter();
  const modelChoice = useModelChoice(initialProject.slug, storedModel, userKey);
  // A refused turn's lock, while "잠금 풀기" is offered; `confirming` is the
  // in-page confirmation step (never a browser dialog).
  const [lockNotice, setLockNotice] = useState<{ confirming: boolean; working: boolean; error: string | null } | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(initialProject.messages ?? []);
  const [input, setInput] = useState(initialDraft);
  const [busy, setBusy] = useState(false);
  const [buildingApk, setBuildingApk] = useState(false);
  const [progressStage, setProgressStage] = useState<string | null>(null);
  // True once the CURRENT request's progress stage indicates real code
  // generation has started (as opposed to still gathering requirements) -
  // this is what actually drives the landing -> split-view transition, not
  // "a message was sent" (see isLanding below). Reset at the start of every
  // send; a plain clarifying-question turn never flips it.
  const [buildStarted, setBuildStarted] = useState(false);
  // V0.3: panel layout. The preview is open by default and the code panel is
  // closed, matching the mockup's intent - a non-developer should land on the
  // app and the conversation, not on source.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(true);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  // Device link ("기기 연결"): shown only for apps with a device feed. It
  // shares the code panel's slot - one of the two at a time. The issued key
  // and code live only here, in memory, for as long as the page is open.
  const [deviceFeed, setDeviceFeed] = useState<PublicDeviceFeed | null>(initialDeviceFeed);
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [deviceIssued, setDeviceIssued] = useState<IssuedDevice | null>(null);
  const [deviceNotice, setDeviceNotice] = useState<string | null>(null);
  // The user confirmed "기기에 넣었어요" for what is on screen. Until then
  // leaving the page (reload, close, a link) asks first: the key and the
  // code cannot be shown again.
  const [deviceSaved, setDeviceSaved] = useState(false);
  const deviceUnsaved = !deviceSaved && !!(deviceIssued?.deviceKey || deviceIssued?.claimCode);
  const hasDevicePanel = !!deviceFeed || !!deviceUnavailable;
  // The design sheet: editable beside the chat while planned; once the app
  // exists, a read-only panel in the code panel's slot. `mobileTab`: which of
  // chat / sheet a narrow window shows.
  const [sheetState, setSheetState] = useState(initialSheet);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<'chat' | 'sheet'>('sheet');
  // Phone width only (CSS hides the tabs and the menu button above 720px):
  // the sidebar is a drawer, and chat / work panels show one at a time.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [workTab, setWorkTab] = useState<'chat' | 'work'>('chat');
  const sideOpen = codeOpen || (deviceOpen && hasDevicePanel) || (sheetOpen && !!sheetState);
  // Cancelling a sent message. `cancelling` only covers the moment between
  // the click and the server confirming - the button has to stop looking
  // clickable immediately, because killing a process group is not instant.
  const [cancelling, setCancelling] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  // The text of the message currently in flight, so cancelling can put it
  // back in the composer instead of losing what the user typed.
  const inFlightTextRef = useRef('');

  useEffect(() => {
    if (!deviceUnsaved) return;
    const LEAVE_TEXT = '기기 열쇠와 연결 코드를 아직 저장하지 않았어요. 이 페이지를 떠나면 다시 볼 수 없어요. 떠날까요?';
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    // In-app links (the sidebar's projects, the start screen) navigate
    // without unloading the page; asked here, in the capture phase, before
    // the router sees the click.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || link.target === '_blank' || link.hasAttribute('download')) return;
      if (!window.confirm(LEAVE_TEXT)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    // Browser Back is a soft navigation (no unload, no click): a guard entry
    // on top of the history catches it. Back lands on this page's own entry;
    // the user is asked, and either really goes back or gets the guard
    // entry again.
    let leaving = false;
    window.history.pushState({ deviceLeaveGuard: true }, '');
    const onPopState = () => {
      if (leaving) return;
      if (window.confirm(LEAVE_TEXT)) {
        leaving = true;
        window.history.back();
      } else {
        window.history.pushState({ deviceLeaveGuard: true }, '');
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPopState);
    // router.push paths (account menu, sign-out) ask through leave-guard.ts.
    setLeaveGuard(LEAVE_TEXT);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPopState);
      setLeaveGuard(null);
    };
  }, [deviceUnsaved]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // The device frame is a FIXED size (see devices.ts) and scaled to fit,
  // rather than stretched to fill: a preview whose proportions change with
  // the window is not showing you a phone. The scale comes from the
  // available height only, which keeps the frame still when the code panel
  // opens or closes.
  const device = DEFAULT_DEVICE;
  const outer = outerSize(device);
  const { ref: canvasRef, width: canvasWidth, height: canvasHeight } = useElementSize<HTMLDivElement>();
  const { ref: splitRef, width: splitWidth } = useElementSize<HTMLDivElement>();
  const { ref: panelsRef, width: panelsWidth } = useElementSize<HTMLDivElement>();
  // Scaled to fit BOTH dimensions of whatever room the panel has, so the
  // frame keeps its proportions however the panel is dragged or the window
  // resized. The measurements are content-box, so the canvas's own padding
  // is already excluded; 30px is what the hint line under the frame takes.
  // An unmeasured canvas (first paint) starts at 1:1 rather than at the
  // floor, which would flash a postage-stamp phone for one frame.
  const fitH = canvasHeight > 0 ? (canvasHeight - 30) / outer.height : 1;
  const fitW = canvasWidth > 0 ? canvasWidth / outer.width : 1;
  const scale = Math.min(1, Math.max(0.2, Math.min(fitH, fitW)));
  const framedWidth = Math.round(outer.width * scale);
  const framedHeight = Math.round(outer.height * scale);

  // How wide the work area wants to be before anyone drags it. With only the
  // preview open that is the device frame plus a margin - a phone is ~390px
  // and a 60% share of a wide window is twice that, which is why opening the
  // preview used to fill the right half with empty dotted background. With
  // the code panel open as well, fall back to the mockup's ~60%.
  //
  // Deliberately derived from the HEIGHT-only fit: the real scale below also
  // considers the panel's width, and feeding that back in here would make the
  // panel's width depend on itself.
  const scaleByHeight = Math.min(1, Math.max(0.2, canvasHeight > 0 ? (canvasHeight - 30) / outer.height : 1));
  const desiredWork = sideOpen
    ? (splitWidth || 1000) * 0.6
    : Math.round(outer.width * scaleByHeight) + 88;
  const defaultChatRatio =
    splitWidth > 0 ? Math.min(0.75, Math.max(0.3, (splitWidth - desiredWork) / splitWidth)) : 0.4;

  // The two draggable splits: chat | work area, and preview | code.
  const chat = useSplitPane({
    container: splitWidth,
    defaultRatio: defaultChatRatio,
    minPx: 320,
    minOtherPx: 300,
    edge: 'right',
  });
  const preview = useSplitPane({
    container: panelsWidth,
    defaultRatio: 0.5,
    minPx: 280,
    minOtherPx: 320,
    edge: 'right',
  });

  // Only the chat list scrolls. scrollIntoView also scrolls every ancestor -
  // the workspace shell (overflow: hidden) included - and while a reply was
  // generated next to the sheet that slid the whole workspace up by hundreds
  // of pixels, leaving a grey band.
  const scrollChatToEnd = () => {
    const list = bottomRef.current?.closest<HTMLElement>('.conversation');
    list?.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  };
  useEffect(() => {
    scrollChatToEnd();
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
      const { data } = await supabase
        .from('platform_projects')
        .select('slug, app_name, status, mode, apk_url, messages, preview_version')
        .eq('slug', project.slug)
        .single();
      if (data && data.status !== 'building_apk') {
        setProject(data);
        setBuildingApk(false);
        // The failure's reason comes from the server page (apkFailure).
        if (data.status === 'apk_failed') router.refresh();
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [buildingApk, project.slug, router]);

  // Put the workspace back the way it was before the cancelled message.
  //
  // The optimistic user bubble is removed rather than left in place with a
  // "취소됨" label, because the server persisted nothing - every branch of
  // the chat route writes the conversation only after a run completes. A
  // bubble that vanished on the next page load would be worse than one that
  // never stayed. The text goes back into the composer so cancelling costs
  // the user nothing: they can edit it and send again.
  function restoreCancelled() {
    setMessages((m) => {
      const last = m[m.length - 1];
      return last?.role === 'user' ? m.slice(0, -1) : m;
    });
    setInput((current) => current || inFlightTextRef.current);
    setBuildStarted(false);
    // Deferred: the textarea is still disabled={busy} at this point, and
    // focusing a disabled element does nothing. By the next tick the finally
    // clause has cleared busy and React has re-enabled it.
    setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
  }

  // Undo a message that is still being processed.
  //
  // Two halves, and the server one is the half that matters. Aborting the
  // fetch only drops this browser's connection; the generator subprocess
  // would keep running - burning Gemini credits and, for freeform, finishing
  // an entire Expo build nobody is waiting for. POST /cancel kills the
  // process group. See lib/generator-runs.ts.
  //
  // When the server did stop a run, the chat response is awaited instead of
  // aborted: a modification whose database change had already landed
  // finishes anyway, and its normal answer must be shown (and the text not
  // put back in the composer, or a resend would apply it twice). Otherwise
  // the answer is { type: 'cancelled' }, at most the kill grace later.
  async function cancelMessage() {
    if (!busy || cancelling) return;
    setCancelling(true);
    let stopped = false;
    try {
      const res = await fetch(`/api/projects/${project.slug}/cancel`, { method: 'POST' });
      stopped = res.ok && (await res.json())?.cancelled === true;
    } catch {
      // Best effort. The abort below still frees the UI, and a run left
      // alive will simply finish and persist nothing the user sees, since
      // this client is no longer reading the response.
    }
    const controller = abortRef.current;
    if (!stopped) {
      controller?.abort();
      return;
    }
    // Bounded: the server SIGKILLs after KILL_GRACE_MS (20s), so an answer
    // that has not come by then is not coming; treat it as cancelled.
    setTimeout(() => controller?.abort(), CANCEL_RESPONSE_WAIT_MS);
  }

  // `override` / `gapChoice`: a choice button's own words and its structured
  // id (the composer is left alone). Only a button sends the id; typed text
  // never counts as a choice on the server.
  async function sendMessage(override?: string, gapChoice?: string) {
    const text = (override ?? input).trim();
    // A model is always sent: until the picker shows one, nothing is sent
    // (the composer says why - modelNote).
    if (!text || busy || !modelChoice.requestModel) return;
    if (override === undefined) setInput('');
    if (inputRef.current) inputRef.current.style.height = 'auto';
    await runTurn(
      `/api/projects/${project.slug}/chat`,
      {
        message: text,
        // Always the model the picker shows; the server refuses a turn without one.
        model: modelChoice.requestModel,
        ...(gapChoice ? { gapChoice } : {}),
      },
      text,
      true
    );
  }

  // "이대로 만들기" on the design sheet: the build is its own request
  // (POST /api/projects/[slug]/build), shown and cancelled like a message.
  async function startBuild() {
    if (busy) return;
    setMobileTab('chat');
    if (!modelChoice.requestModel) {
      setMessages((m) => [...m, { role: 'ai', text: modelNote ?? '모델 목록을 불러오는 중이에요. 잠시 후 다시 눌러 주세요.' }]);
      return;
    }
    await runTurn(
      `/api/projects/${project.slug}/build`,
      { model: modelChoice.requestModel },
      BUILD_REQUEST_TEXT,
      false
    );
  }

  // `typed`: the text was typed by the creator (a cancel puts it back in the
  // composer; a refused build request takes its bubble away instead).
  async function runTurn(url: string, body: Record<string, unknown>, text: string, typed: boolean) {
    setMessages((m) => [...m, { role: 'user', text }]);
    setLockNotice(null);
    setBusy(true);
    setBuildStarted(false);

    const controller = new AbortController();
    abortRef.current = controller;
    inFlightTextRef.current = typed ? text : '';

    // Everything from here is wrapped: res.json() used to run BEFORE
    // setBusy(false) with no catch, so any non-JSON response (a 500 HTML
    // error page) or a dropped connection threw and left busy stuck true
    // forever - spinner spinning, input disabled, only a reload to escape.
    // The finally clause is the actual fix; the catch just says something
    // useful instead of failing silently.
    let result: ChatResponse = {};
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      result = await res.json();
      if (res.status === 409 && result.lock?.unlockable) setLockNotice({ confirming: false, working: false, error: null });
      // A build the server refused (limits, a choice still open) never
      // started: its bubble goes, the reason is shown below.
      if (!res.ok && !typed) {
        setMessages((m) => {
          const last = m[m.length - 1];
          return last?.role === 'user' ? m.slice(0, -1) : m;
        });
      }
    } catch (err) {
      // An abort is not a connection failure - it is what the user asked
      // for. Telling them the server dropped would be wrong, and the
      // cancellation is already handled below via restoreCancelled().
      if ((err as Error)?.name === 'AbortError') {
        restoreCancelled();
        return;
      }
      setMessages((m) => [
        ...m,
        { role: 'ai', text: '서버와 연결이 끊겼어요. 잠시 후 다시 시도해주세요. (방금 보낸 내용은 반영되지 않았어요)' },
      ]);
      return;
    } finally {
      abortRef.current = null;
      setBusy(false);
      setCancelling(false);
      setProgressStage(null);
    }

    // The server can also report the cancellation normally: POST /cancel
    // kills the subprocess, the chat route catches CancelledError and
    // answers { type: 'cancelled' }, and that response can win the race
    // against this client's own abort.
    if (result.type === 'cancelled') {
      restoreCancelled();
      return;
    }

    // Each of these falls back rather than pushing `undefined` as message
    // text: typing the response surfaced that they all assumed the field was
    // present, and an absent one would have rendered an empty bubble.
    if (result.type === 'question') {
      setMessages((m) => [
        ...withGapResolved(m, result.gapChoiceUsed),
        {
          role: 'ai',
          text: result.question ?? '(응답을 받지 못했어요)',
          ...(result.coreGaps?.length ? { coreGaps: result.coreGaps } : {}),
          ...(result.gapChoices?.length ? { gapChoices: result.gapChoices } : {}),
        },
      ]);
      setProject((p) => ({ ...p, status: result.status ?? 'chatting' }));
    } else if (result.type === 'plan') {
      setMessages((m) => [...withGapResolved(m, result.gapChoiceUsed), { role: 'ai', text: result.note ?? '설계서를 만들었어요.' }]);
      if (result.sheet && typeof result.sheetVersion === 'number') setSheetState({ sheet: result.sheet, version: result.sheetVersion });
      setProject((p) => ({ ...p, status: 'planned', app_name: result.appName ?? p.app_name }));
      setMobileTab('sheet');
    } else if (result.type === 'spec') {
      setMessages((m) => [
        ...withGapResolved(m, result.gapChoiceUsed),
        {
          ...withModel(result.note || (result.generateOk ? '앱이 생성됐습니다.' : '생성 중 오류가 발생했습니다.'), result.model),
          ...(result.coreGaps?.length ? { coreGaps: result.coreGaps } : {}),
          ...(result.detail ? { detail: result.detail } : {}),
        },
      ]);
      setProject((p) => ({
        ...p,
        app_name: result.appName ?? p.app_name,
        status: result.generateOk ? 'ready' : 'failed',
        ...(typeof result.previewVersion === 'number' ? { preview_version: result.previewVersion } : {}),
      }));
      if (result.deviceFeed) {
        setDeviceFeed(result.deviceFeed);
        if (result.device?.issued) {
          setDeviceIssued(result.device.issued);
          setDeviceSaved(false);
        }
        setDeviceNotice(
          result.device?.issued || !result.device?.message
            ? null
            : [result.device.message, result.device.reason].filter(Boolean).join(' ')
        );
        // The key and the code are shown once: open the panel that shows them.
        setCodeOpen(false);
        setDeviceOpen(true);
      }
    } else if (result.type === 'modified') {
      // V0.2: successful modification - bump preview_version so the iframe's
      // cache-busting query param changes and it reloads the rebuilt export.
      setMessages((m) => [...m, withModel(result.note ?? '수정이 적용됐습니다.', result.model)]);
      setProject((p) => ({ ...p, preview_version: result.previewVersion ?? p.preview_version + 1 }));
    } else if (
      result.type === 'declined' ||
      result.type === 'rolled_back' ||
      result.type === 'unsupported' ||
      result.type === 'failed'
    ) {
      setMessages((m) => [...m, { role: 'ai', text: result.message ?? '요청을 처리하지 못했어요.', ...(result.detail ? { detail: result.detail } : {}) }]);
    } else if (result.error) {
      // The route no longer sends raw generator output here (see
      // lib/user-errors.ts); anything left is a short message already.
      setMessages((m) => [...m, { role: 'ai', text: result.error ?? '요청을 처리하지 못했어요.' }]);
    }
  }

  // "잠금 풀기" (POST /api/projects/[slug]/unlock), after the in-page confirm.
  async function unlockProject() {
    setLockNotice((n) => n && { ...n, working: true, error: null });
    try {
      const res = await fetch(`/api/projects/${project.slug}/unlock`, { method: 'POST' });
      const data: { released?: boolean; error?: string } | null = await res.json().catch(() => null);
      if (!res.ok) {
        setLockNotice((n) => n && { ...n, working: false, confirming: false, error: data?.error ?? '잠금을 풀지 못했어요. 잠시 후 다시 시도해 주세요.' });
        return;
      }
      setLockNotice(null);
      if (project.status === 'building_apk') {
        setBuildingApk(false);
        setProject((p) => ({ ...p, status: 'apk_failed' }));
      }
      setMessages((m) => [...m, { role: 'ai', text: '잠금을 풀었어요. 멈춰 있던 작업은 중단됐고, 이제 다시 보낼 수 있어요.' }]);
    } catch {
      setLockNotice((n) => n && { ...n, working: false, confirming: false, error: '서버와 연결이 끊겼어요. 잠시 후 다시 시도해 주세요.' });
    }
  }

  function withModel(text: string, model: string | null | undefined): ChatMessage {
    return model ? { role: 'ai', text, model } : { role: 'ai', text };
  }

  async function requestApk() {
    const statusBefore = project.status;
    setBuildingApk(true);
    setProject((p) => ({ ...p, status: 'building_apk' }));
    // Every refusal carries a user-facing explanation in `error`; a refusal
    // because the project is locked may also offer "잠금 풀기".
    let refusal: string | null = null;
    setLockNotice(null);
    try {
      const res = await fetch(`/api/projects/${project.slug}/apk`, { method: 'POST' });
      if (!res.ok) {
        const data: { error?: unknown; lock?: LockInfo } | null = await res.json().catch(() => null);
        if (typeof data?.error === 'string' && data.error) refusal = data.error;
        if (res.status === 409 && data?.lock?.unlockable) setLockNotice({ confirming: false, working: false, error: null });
        throw new Error(String(res.status));
      }
    } catch {
      // Same failure mode as sendMessage had: without this the UI sits on
      // "APK 빌드 중..." forever even though nothing was ever started.
      setBuildingApk(false);
      setProject((p) => ({ ...p, status: statusBefore }));
      setMessages((m) => [
        ...m,
        { role: 'ai', text: refusal ?? 'APK 빌드를 시작하지 못했어요. 잠시 후 다시 시도해주세요.' },
      ]);
    }
  }

  const isReady = project.status === 'ready' || project.status === 'ready_with_apk';
  // Nothing is sent without a model (the server refuses it): until the picker
  // shows one, the composer says why instead.
  const modelNote = modelChoice.requestModel
    ? null
    : modelChoice.loadFailed
    ? '모델 목록을 불러오지 못해서 다시 불러오고 있어요. 모델이 보이면 보낼 수 있어요.'
    : modelChoice.catalog && modelChoice.catalog.models.length > 0
    ? '사용할 수 있는 모델이 없어서 지금은 보낼 수 없어요.'
    : '모델 목록을 불러오는 중이에요.';
  // V0.2: a ready project can be modified via chat (generator/modify.js),
  // so it's no longer locked. Only genuinely unmodifiable states are: no
  // working app to modify, or a build in progress (building_apk - avoid racing
  // a concurrent APK build with a code change). After a failure ('failed',
  // 'apk_failed') the server accepts a new message, so the input stays open.
  const isBlocked = project.status === 'building_apk';
  const isFailed = project.status === 'failed' || project.status === 'apk_failed';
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

  // The preview's address comes from the server: with a separate preview
  // origin configured it is a short-lived signed link there (see
  // lib/preview-origin.ts), so it is fetched per project and per preview
  // version - a modification reloads the iframe with a fresh link.
  //
  // The link expires. Swapping the iframe's src reloads the app and loses its
  // state, so the link is renewed only when the current one is about to stop
  // working (a few minutes before expiry - lazily loaded assets would start
  // failing after it), or when the preview reports that it loaded with an
  // expired link (the app reloaded itself after expiry).
  const [previewSrc, setPreviewSrc] = useState<{
    slug: string;
    version: number;
    url: string;
    expiresAt: number | null;
  } | null>(null);
  const [previewSrcError, setPreviewSrcError] = useState(false);
  const [previewLinkRenewal, setPreviewLinkRenewal] = useState(0);
  useEffect(() => {
    if (!isReady) return;
    let cancelled = false;
    const slug = project.slug;
    const version = project.preview_version;
    (async () => {
      try {
        const res = await fetch(`/api/projects/${slug}/preview-url`, { cache: 'no-store' });
        const data = res.ok ? await res.json() : null;
        if (cancelled) return;
        if (typeof data?.url === 'string') {
          setPreviewSrc({ slug, version, url: data.url, expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : null });
          setPreviewSrcError(false);
        } else {
          setPreviewSrcError(true);
        }
      } catch {
        if (!cancelled) setPreviewSrcError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isReady, project.slug, project.preview_version, previewLinkRenewal]);

  const previewExpiresAt = previewSrc?.expiresAt ?? null;
  const previewLinkUrl = previewSrc?.url ?? null;
  useEffect(() => {
    if (previewExpiresAt === null || !previewLinkUrl) return;
    const renewAt = previewExpiresAt - 5 * 60 * 1000;
    const timer = setTimeout(() => setPreviewLinkRenewal((n) => n + 1), Math.max(0, renewAt - Date.now()));
    let previewOrigin: string | null = null;
    try {
      previewOrigin = new URL(previewLinkUrl, window.location.href).origin;
    } catch {
      previewOrigin = null;
    }
    // Sent by the preview route's "link expired" page (lib/preview-origin.ts).
    function onMessage(event: MessageEvent) {
      if (event.origin === previewOrigin && event.data === 'app-builder:preview-expired') {
        setPreviewLinkRenewal((n) => n + 1);
      }
    }
    window.addEventListener('message', onMessage);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
    };
  }, [previewExpiresAt, previewLinkUrl]);
  const previewUrl =
    previewSrc && previewSrc.slug === project.slug && previewSrc.version === project.preview_version
      ? `${previewSrc.url}?v=${previewSrc.version}`
      : null;

  // Collapse the sidebar to its icon rail the first time the split view
  // appears, which is where the horizontal space is actually needed. Tracked
  // against the previous value rather than derived from isLanding so that
  // re-expanding it by hand in the split view sticks.
  const wasLanding = useRef(isLanding);
  useEffect(() => {
    if (wasLanding.current && !isLanding) setSidebarCollapsed(true);
    if (!wasLanding.current && isLanding) setSidebarCollapsed(false);
    wasLanding.current = isLanding;
  }, [isLanding]);

  const sidebar = (
    <WorkspaceSidebar
      collapsed={sidebarCollapsed}
      onToggle={() => setSidebarCollapsed((v) => !v)}
      projects={projects}
      moreAfter={moreAfter}
      currentSlug={project.slug}
      accountLabel={accountLabel}
      onRenamed={(_slug, name) => setProject((p) => ({ ...p, app_name: name }))}
    />
  );

  const navButton = (floating: boolean) => (
    <button
      type="button"
      className={`mobile-nav-button ${floating ? 'floating' : ''}`}
      aria-label="프로젝트 메뉴 열기"
      onClick={() => {
        setSidebarCollapsed(false);
        setMobileNavOpen(true);
      }}
    >
      <Icon name="menu" size={20} />
    </button>
  );
  const navOpen = mobileNavOpen && !sidebarCollapsed;
  const closeNav = () => {
    setMobileNavOpen(false);
    setSidebarCollapsed(true);
  };
  const navBackdrop = navOpen && (
    <button type="button" className="mobile-nav-backdrop" aria-label="메뉴 닫기" onClick={closeNav} />
  );

  // `large`: the start screen's composer, whose menus open downwards (the
  // composer sits mid-screen); the chat composer's open upwards.
  const composer = (large: boolean) => (
    <div className={`composer ${large ? 'composer-large' : ''}`}>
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
          project.status === 'failed'
            ? '어떻게 바꿔서 다시 만들까요? 예: 그래프는 빼 주세요'
            : isReady || project.status === 'apk_failed'
            ? '앱에서 바꾸고 싶은 내용을 입력하세요.'
            : project.mode === 'freeform'
            ? '만들고 싶은 앱을 편하게 설명해 주세요.'
            : '만들고 싶은 앱을 설명해 주세요.'
        }
        aria-label="메시지 입력"
        rows={1}
        autoFocus
        onInput={(e) => {
          const el = e.currentTarget;
          el.style.height = 'auto';
          el.style.height = `${Math.min(el.scrollHeight, large ? 260 : 180)}px`;
        }}
        disabled={busy || isBlocked}
      />
      {modelNote && (
        <p className="composer-note" role="status">
          {modelNote}
        </p>
      )}
      <div className="composer-bar">
        <div className="composer-bar-end">
          <ModelPicker choice={modelChoice} placement={large ? 'down' : 'up'} disabled={busy} />
          {/* One button in two states, the way every chat UI does it - the stop
              control has to be where the user's cursor already is. type="button"
              while stopping so it never submits the form it sits in. */}
          {busy ? (
            <button
              type="button"
              className="send-button stop-button"
              onClick={cancelMessage}
              disabled={cancelling}
              aria-label="전송 취소"
              title={cancelling ? '취소하는 중...' : '취소'}
            >
              <Icon name="stop" size={18} />
            </button>
          ) : (
            <button
              type="submit"
              className="send-button"
              disabled={isBlocked || !input.trim() || !modelChoice.requestModel}
              aria-label="메시지 보내기"
            >
              <Icon name="send" size={18} />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  // Shared between the landing (once a conversation has started) and the
  // split-view chat pane - same thread rendering either way, just a
  // different surrounding container/width.
  const openGap = openGapIndex(messages);
  const conversation = (
    <div className="conversation">
      {messages.map((m, i) =>
        // The sheet's "이대로 만들기" is stored as a user turn (the build
        // route), but the creator did not type it: a system line.
        m.role === 'user' && m.text === BUILD_REQUEST_TEXT ? (
          <p className="chat-system-line" key={i}>
            설계서대로 만들기를 시작했어요
          </p>
        ) : m.role === 'user' ? (
          <div className="user-message" key={i}>
            <p>{m.text}</p>
          </div>
        ) : (
          <div className="ai-message" key={i}>
            <div className="ai-badge">A</div>
            <div className="message-content">
              {m.coreGaps && m.coreGaps.length > 0 && <CoreGapBlock gaps={m.coreGaps} resolved={resolvedChoice(m, i === openGap)} />}
              <ChatText text={m.text} />
              {m.detail && (
                <details className="chat-detail">
                  <summary>자세히</summary>
                  <pre>{m.detail}</pre>
                </details>
              )}
              {m.gapChoices && m.gapChoices.length > 0 && i === openGap && (
                <div className="gap-choices">
                  {m.gapChoices.map((choice, n) => (
                    <button
                      key={choice.id}
                      type="button"
                      className={n === 0 ? 'gap-choice gap-choice-primary' : 'gap-choice'}
                      disabled={busy || isBlocked}
                      onClick={() => sendMessage(choice.reply, choice.id)}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
              )}
              {m.model && <p className="message-model">생성 모델 · {m.model}</p>}
            </div>
          </div>
        )
      )}
      {lockNotice && !busy && (
        <div className="chat-notice danger lock-notice" role="status">
          {lockNotice.confirming ? (
            <>
              <span>잠금을 풀면 이 프로젝트에서 아직 돌고 있는 작업이 있어도 멈추고, 그 작업의 결과는 남지 않아요. 풀까요?</span>
              <span className="lock-notice-actions">
                <button type="button" className="lock-button" disabled={lockNotice.working} onClick={unlockProject}>
                  {lockNotice.working ? '푸는 중...' : '잠금 풀기'}
                </button>
                <button type="button" className="lock-button-secondary" disabled={lockNotice.working} onClick={() => setLockNotice((n) => n && { ...n, confirming: false })}>
                  그대로 두기
                </button>
              </span>
            </>
          ) : (
            <>
              <span>{lockNotice.error ?? '이 프로젝트가 한동안 잠겨 있어요. 앞선 작업이 멈춘 채 남아 있는 것 같으면 잠금을 풀 수 있어요.'}</span>
              <span className="lock-notice-actions">
                <button type="button" className="lock-button" onClick={() => setLockNotice((n) => n && { ...n, confirming: true, error: null })}>
                  잠금 풀기
                </button>
              </span>
            </>
          )}
        </div>
      )}
      {busy && (
        <div className="ai-message">
          <div className="ai-badge">A</div>
          <div className="message-content">
            <span className="working-label">
              <i />
              {cancelling ? '취소하고 있어요...' : progressStage || '생각하고 있어요...'}
            </span>
          </div>
        </div>
      )}
      <div ref={bottomRef} />
    </div>
  );

  const chatComposer = (
    <form
      className="chat-composer"
      onSubmit={(e) => {
        e.preventDefault();
        sendMessage();
      }}
    >
      {composer(false)}
      <p>Enter로 전송 · Shift + Enter로 줄바꿈</p>
    </form>
  );

  // ---------------------------------------------------------------------
  // Landing: nothing built yet.
  // ---------------------------------------------------------------------
  if (isLanding) {
    return (
      <div className={`workspace-shell ${navOpen ? 'nav-open' : ''}`}>
        {sidebar}
        {navBackdrop}
        <div className="workspace">
          {navButton(true)}
          {messages.length === 0 ? (
            <main className="empty-project">
              <div className="empty-content">
                <div className="welcome-mark">
                  <span />
                  <i />
                </div>
                <p className="welcome-kicker">아이디어를 앱으로</p>
                <h1>어떤 앱을 만들고 싶으세요?</h1>
                <p className="welcome-description">
                  코딩을 몰라도 괜찮아요. 만들고 싶은 모습을 이야기해 주세요.
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendMessage();
                  }}
                >
                  {composer(true)}
                </form>
                <div className="examples">
                  <span>이렇게 시작해 보세요</span>
                  <div>
                    {EXAMPLES.map((example) => (
                      <button
                        key={example}
                        type="button"
                        onClick={() => {
                          setInput(example);
                          inputRef.current?.focus();
                        }}
                      >
                        {example}
                        <Icon name="arrow" size={14} />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <p className="empty-footnote">
                App Builder AI가 앱의 구성부터 미리보기까지 함께 만들어요.
              </p>
            </main>
          ) : (
            <section className="chat-pane">
              {conversation}
              {chatComposer}
            </section>
          )}
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------
  // Split view: a build has started, or an app already exists.
  // ---------------------------------------------------------------------
  const panelsVisible = previewOpen || sideOpen;
  // 'apk_failed' too: the app itself built, and the server accepts a retry.
  const canBuildApk = (isReady || project.status === 'apk_failed') && !buildingApk;
  // The sheet beside the chat, in place of the preview: while planned (or
  // after a failed build from it), until a build from it actually starts.
  const sheetMode = !!sheetState && SHEET_STATUSES.includes(project.status) && !isGeneratingNow;
  const sheetPanel = (editable: boolean, onClose?: () => void) =>
    sheetState && (
      <SheetPanel
        slug={project.slug}
        sheet={sheetState.sheet}
        version={sheetState.version}
        moods={moods}
        editable={editable}
        busy={busy || isBlocked}
        kitPreview={kitPreview}
        onSaved={(sheet, version) => {
          setSheetState({ sheet, version });
          setProject((p) => ({ ...p, app_name: sheet.appName !== sheetState.sheet.appName ? sheet.appName : p.app_name }));
        }}
        onBuild={startBuild}
        onClose={onClose}
      />
    );

  return (
    <div className={`workspace-shell ${navOpen ? 'nav-open' : ''}`}>
      {sidebar}
      {navBackdrop}
      <div className="workspace">
        <header className="workspace-topbar">
          {navButton(false)}
          <div className="project-identity">
            <div className="project-mini-icon">
              <Icon name="album" size={17} />
            </div>
            <div
              className="project-name"
              style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}
            >
              <span>App Builder</span>
              <strong>{project.app_name || project.slug}</strong>
            </div>
            {/* No chips here. The mockup's topbar is the project identity and
                the panel controls, nothing else - and "✅ 완성" next to a
                running preview said nothing the preview did not already show.
                Failure and build states still surface in the conversation and
                on the APK button. */}
          </div>
          <div className="topbar-actions">
            <ModeSwitch slug={project.slug} current="build" />
            {!sheetMode && (
            <>
            <button
              className={`panel-toggle ${previewOpen ? 'on' : ''}`}
              onClick={() => setPreviewOpen((v) => !v)}
              aria-pressed={previewOpen}
            >
              <Icon name="preview" size={16} />
              미리보기
              <span />
            </button>
            <button
              className={`panel-toggle ${codeOpen ? 'on' : ''}`}
              onClick={() => {
                setDeviceOpen(false);
                setSheetOpen(false);
                setCodeOpen((v) => !v);
              }}
              aria-pressed={codeOpen}
            >
              <Icon name="code" size={16} />
              코드
              <span />
            </button>
            {hasDevicePanel && (
              <button
                className={`panel-toggle ${deviceOpen ? 'on' : ''}`}
                onClick={() => {
                  setCodeOpen(false);
                  setSheetOpen(false);
                  setDeviceOpen((v) => !v);
                }}
                aria-pressed={deviceOpen}
              >
                <Icon name="link" size={16} />
                기기 연결
                <span />
              </button>
            )}
            {sheetState && (
              <button
                className={`panel-toggle ${sheetOpen ? 'on' : ''}`}
                onClick={() => {
                  setCodeOpen(false);
                  setDeviceOpen(false);
                  setSheetOpen((v) => !v);
                }}
                aria-pressed={sheetOpen}
              >
                <Icon name="file" size={16} />
                설계서
                <span />
              </button>
            )}
            <div className="topbar-divider" />
            {/* APK only. The source download used to sit attached to this
                button as a second segment, which was a mistake: two actions
                with completely different results (a phone build vs. a zip of
                source) read as one control, and clicking its right-hand end
                downloaded a file nobody asked for. The download now lives in
                the code panel's own header, where "take this code" belongs. */}
            <button
              className={`apk-button ${canBuildApk ? 'enabled' : ''}`}
              disabled={!canBuildApk}
              onClick={requestApk}
              title={
                canBuildApk
                  ? '휴대폰에 설치할 수 있는 APK 파일을 만듭니다.'
                  : '앱이 완성되면 APK를 만들 수 있어요.'
              }
            >
              <span className="phone-glyph" />
              {buildingApk ? 'APK 빌드 중...' : project.apk_url ? 'APK 다시 받기' : 'APK 빌드'}
            </button>
            </>
            )}
          </div>
        </header>

        {sheetMode && (
          <div className="sheet-tabs" role="tablist" aria-label="화면 전환">
            <button type="button" role="tab" aria-selected={mobileTab === 'chat'} onClick={() => setMobileTab('chat')}>
              대화
            </button>
            <button type="button" role="tab" aria-selected={mobileTab === 'sheet'} onClick={() => setMobileTab('sheet')}>
              설계서
            </button>
          </div>
        )}
        {!sheetMode && (
          <div className="sheet-tabs" role="tablist" aria-label="화면 전환">
            <button type="button" role="tab" aria-selected={workTab === 'chat'} onClick={() => setWorkTab('chat')}>
              대화
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workTab === 'work' && !sheetOpen}
              onClick={() => {
                setWorkTab('work');
                setPreviewOpen(true);
                setCodeOpen(false);
                setDeviceOpen(false);
                setSheetOpen(false);
              }}
            >
              미리보기
            </button>
            {sheetState && (
              <button
                type="button"
                role="tab"
                aria-selected={workTab === 'work' && sheetOpen}
                onClick={() => {
                  setWorkTab('work');
                  setPreviewOpen(false);
                  setCodeOpen(false);
                  setDeviceOpen(false);
                  setSheetOpen(true);
                }}
              >
                설계서
              </button>
            )}
          </div>
        )}
        <div className={`split-workspace ${sheetMode ? 'sheet-split' : ''}`} data-tab={sheetMode ? mobileTab : workTab} ref={splitRef}>
          <section
            className="chat-pane split-chat"
            // The dragged width applies ONLY while a work panel is open. With
            // both closed there is nothing to share the row with, so the chat
            // takes all of it - keeping the 40% here is what left a blank
            // white slab next to the conversation.
            style={
              sheetMode
                ? { flex: '0 0 auto', width: 'min(440px, 40%)', borderRight: '1px solid var(--border)' }
                : panelsVisible && chat.width
                ? { flex: '0 0 auto', width: chat.width, borderRight: '1px solid var(--border)' }
                : { flex: '1 1 auto', width: 'auto', borderRight: 'none' }
            }
          >
            {conversation}
            {(isBlocked || isFailed) && (
              <div className="chat-notice danger" role="status">
                {project.status === 'failed' && sheetMode
                  ? "만들다가 멈췄어요. 설계서에서 '이대로 만들기'를 다시 누르거나, 바꾸고 싶은 점을 말해 주세요."
                  : project.status === 'failed'
                  ? '만들다가 멈췄어요. 바꾸고 싶은 점을 적어서 보내면 이어서 다시 만들어 볼게요.'
                  : project.status === 'apk_failed'
                  ? apkFailure?.message.replace(/\*\*/g, '') ?? 'APK 파일을 만들지 못했지만 앱은 그대로 쓸 수 있어요. 수정은 계속할 수 있어요.'
                  : 'APK 빌드가 진행 중이라 지금은 수정할 수 없어요. 끝나면 다시 시도해주세요.'}
              </div>
            )}
            {isReady && !isBlocked && messages.length > 0 && messages[messages.length - 1].role !== 'ai' && (
              <div className="chat-notice info">더 고치고 싶은 부분을 편하게 말씀해주세요.</div>
            )}
            {chatComposer}
          </section>

          {/* Not rendered at all when both panels are closed, so the
              conversation gets the whole window. It used to render a
              placeholder panel that just said "열 수 있어요" while holding
              300px of empty grey next to a cramped chat - the toggles that
              reopen a panel are in the topbar, right there. */}
          {sheetMode && sheetPanel(true)}

          {!sheetMode && (previewOpen || sideOpen) && (
            <div {...chat.handleProps} aria-label="채팅 영역 너비 조절" />
          )}

          {!sheetMode && (previewOpen || sideOpen) && (
          <div
            className="work-panels"
            ref={panelsRef}
            style={{ position: 'relative', display: 'flex', flex: '1 1 0%', minWidth: 0 }}
          >
            {previewOpen && (
              <section
                className={`preview-panel ${previewExpanded ? 'panel-expanded' : ''}`}
                // Takes a dragged share of the work area when the code panel
                // is open beside it, and all of it otherwise. No width while
                // expanded, where the panel covers the whole work area and an
                // explicit width would fight `inset: 0`.
                style={
                  previewExpanded
                    ? undefined
                    : {
                        display: 'flex',
                        flexDirection: 'column',
                        minWidth: 0,
                        minHeight: 0,
                        ...(sideOpen
                          ? { flex: '0 0 auto', width: preview.width }
                          : { flex: '1 1 0%' }),
                      }
                }
              >
                <header className="panel-header">
                  <div className="panel-title">
                    <Icon name="preview" size={17} />
                    <h2>미리보기</h2>
                    {isReady && (
                      <span className="live-status">
                        <i /> 실행 중
                      </span>
                    )}
                  </div>
                  <div className="panel-tools">
                    <button
                      className="icon-button"
                      aria-label={previewExpanded ? '미리보기 축소' : '미리보기 확대'}
                      onClick={() => setPreviewExpanded((v) => !v)}
                    >
                      <Icon name="expand" size={17} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label="미리보기 닫기"
                      onClick={() => setPreviewOpen(false)}
                    >
                      <Icon name="x" size={18} />
                    </button>
                  </div>
                </header>

                {project.apk_url && (
                  <a className="apk-link" href={project.apk_url}>
                    APK 다운로드: {project.apk_url}
                  </a>
                )}

                <div
                  className="preview-canvas"
                  ref={canvasRef}
                  style={{
                    display: 'flex',
                    flex: 1,
                    minHeight: 0,
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    overflow: 'hidden',
                  }}
                >
                  {/* Two elements on purpose: the outer one occupies the
                      SCALED size in layout, the inner one is the frame at its
                      true device size with a transform applied. A transform
                      alone does not change layout size, so without the outer
                      box the canvas would reserve room for an unscaled
                      844px-tall phone and clip it. */}
                  <div
                    className="phone-stage"
                    // position/transform inline, not in globals.css: the frame
                    // is centred by translate(-50%, -50%), which needs the
                    // stage to be the positioned ancestor. When Turbopack
                    // served a stale globals.css in dev, the stage lost
                    // `position: relative` and the frame slid half its own
                    // size up and to the left, out of the panel.
                    style={{ position: 'relative', flex: '0 0 auto', width: framedWidth, height: framedHeight }}
                  >
                    <div
                      className="phone"
                      style={{
                        position: 'absolute',
                        top: '50%',
                        left: '50%',
                        width: outer.width,
                        height: outer.height,
                        transformOrigin: 'center center',
                        transform: `translate(-50%, -50%) scale(${scale})`,
                      }}
                    >
                      <div className="phone-speaker" />
                      {isReady && previewUrl ? (
                      // sandbox: the app is model-written code. It keeps its
                      // own origin (allow-same-origin - with a separate
                      // preview origin that is not the platform's) so its own
                      // storage and Supabase session work, but it cannot
                      // navigate the platform tab away.
                      // allow: a cross-origin frame gets no camera, location
                      // or clipboard access unless delegated here, and the
                      // generated apps' camera / location / copy features
                      // would only ever show "refused" in the preview. The
                      // browser still asks the user each time a grant is new;
                      // a grant is remembered for this platform's origin, so
                      // it covers later previews (all model-written code) too.
                      // clipboard-read is deliberately NOT delegated: a
                      // remembered grant would let any later preview read the
                      // clipboard (passwords, tokens) silently. Nothing else
                      // (microphone, payment, USB, ...) is delegated either.
                      <iframe
                        key={project.preview_version}
                        src={previewUrl}
                        title="앱 미리보기"
                        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
                        allow="camera; geolocation; clipboard-write"
                      />
                    ) : isReady ? (
                      <div className="preview-placeholder">
                        {previewSrcError ? '미리보기를 불러오지 못했어요.\n페이지를 새로고침해 주세요.' : '미리보기를 불러오는 중...'}
                      </div>
                    ) : isGeneratingNow ? (
                      <div className="progress-screen">
                        <div className="build-orbit">
                          <div className="orbit-ring" />
                          <div className="orbit-core">A</div>
                        </div>
                        <p className="progress-kicker">{project.app_name || '새 프로젝트'}</p>
                        <h3>앱을 만들고 있어요</h3>
                        <p className="progress-copy">
                          설계한 화면과 기능을 연결하고, 실제로 빌드되는지까지 확인하고 있어요.
                        </p>
                        {/* One line, because the pipeline reports one stage.
                            A done/active/waiting checklist would have to
                            invent the stages it has not been told about. */}
                        <div className="progress-stage">
                          <span className="stage-spinner" />
                          {progressStage || '준비하고 있어요...'}
                        </div>
                      </div>
                      ) : (
                        <div className="preview-placeholder">
                          {project.status === 'failed'
                            ? '생성에 실패했습니다.\n왼쪽 대화에서 이어서 다시 시도할 수 있어요.'
                            : '앱이 생성되면 여기에서 바로 실행됩니다.'}
                        </div>
                      )}
                    </div>
                  </div>
                  <p className="preview-hint">
                    {device.label} · {device.width}×{device.height}
                    {scale < 1 ? ` (${Math.round(scale * 100)}%)` : ''}
                  </p>
                </div>
              </section>
            )}

            {previewOpen && sideOpen && (
              <div {...preview.handleProps} aria-label="미리보기 너비 조절" />
            )}

            {codeOpen && (
              <CodePanel
                slug={project.slug}
                version={project.preview_version}
                onClose={() => setCodeOpen(false)}
              />
            )}

            {deviceOpen && deviceFeed && !codeOpen && (
              <DevicePanel
                slug={project.slug}
                feed={deviceFeed}
                issued={deviceIssued}
                notice={deviceNotice}
                unsaved={deviceUnsaved}
                onIssued={(patch) => {
                  setDeviceNotice(null);
                  setDeviceIssued((cur) => ({ ...(cur ?? {}), ...patch }));
                  if (patch.deviceKey || patch.claimCode) setDeviceSaved(false);
                }}
                onAcknowledge={() => setDeviceSaved(true)}
                onClose={() => setDeviceOpen(false)}
              />
            )}
            {deviceOpen && !deviceFeed && deviceUnavailable && !codeOpen && (
              <DeviceUnavailablePanel reason={deviceUnavailable} onClose={() => setDeviceOpen(false)} />
            )}

            {sheetOpen && !codeOpen && !deviceOpen && sheetPanel(false, () => setSheetOpen(false))}

          </div>
          )}
        </div>
      </div>
    </div>
  );
}

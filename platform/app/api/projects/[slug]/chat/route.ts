import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { ACCOUNT_DELETING_MESSAGE, isAccountDeleting } from '@/lib/account-marker';
import { isValidSlug } from '@/lib/generated-projects';
import { checkRequestedModel, modelDisplayName, resolveDefaultModel } from '@/lib/model-catalog';
import { saveProjectModel } from '@/lib/project-model';
import { deviceFeedOf, issueDevice, mayHaveDevice, publicFeed, readProjectSpec, sanitizeContract, type DeviceFeed } from '@/lib/device-link';
import { diagnosticText, toUserMessage } from '@/lib/user-errors';
import {
  CancelledError,
  chatLockFreeFilter,
  expireStaleApkBuild,
  GeneratorStartError,
  reserveTurnSlot,
  runGeneratorScript,
} from '@/lib/generator-runs';
import {
  claimUsage,
  maxConcurrentGenerations,
  maxConcurrentTurnsPerUser,
  releaseUsage,
  SERVER_BUSY_MESSAGE,
  USER_BUSY_MESSAGE,
  type UsageUser,
} from '@/lib/usage-limits';

// `model` (ai messages only): which generation model produced the result,
// as shown under the message.
//
// `coreGaps` / `gapChoices` (ai messages only): what the app will NOT do, told
// before the build (generator/lib/core-gaps.js), and the answers offered when
// one of them makes it another kind of app. Kept with the message so a reload
// shows the same warning.
type CoreGap = {
  feature: string;
  whyMissing: string;
  whatYouGetInstead: string;
  productChange: 'different_product' | 'reduced';
  confirmedByUser?: boolean;
};
type GapChoice = { id: string; label: string; reply: string };
// `gapResolved`: the button id the user pressed on this confirmation (it is
// then closed); a confirmation without it is still open.
type ChatMsg = { role: 'user' | 'ai'; text: string; model?: string; coreGaps?: CoreGap[]; gapChoices?: GapChoice[]; gapResolved?: string };

const GAP_CHOICE_IDS = ['reduced', 'wait', 'change'];

/** Index of the newest ai message whose gap choices are still open, or -1. */
function openGapIndex(msgs: ChatMsg[]): number {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'ai' && m.gapChoices?.length) return m.gapResolved ? -1 : i;
  }
  return -1;
}

/** Closes the open confirmation, if any, with the button that was pressed. */
function markGapResolved(msgs: ChatMsg[], used: unknown) {
  if (typeof used !== 'string' || !GAP_CHOICE_IDS.includes(used)) return;
  const i = openGapIndex(msgs);
  if (i >= 0) msgs[i] = { ...msgs[i], gapResolved: used };
}

const GAP_TEXT_MAX = 400;
const isShortText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= GAP_TEXT_MAX;

/** The generator's coreGaps, checked field by field (it is stored and rendered); null when it is not a list. */
function coreGapsOf(raw: unknown): CoreGap[] | null {
  if (!Array.isArray(raw)) return null;
  const gaps: CoreGap[] = [];
  for (const g of raw.slice(0, 8) as Record<string, unknown>[]) {
    if (!g || !isShortText(g.feature) || !isShortText(g.whyMissing) || !isShortText(g.whatYouGetInstead)) continue;
    gaps.push({
      feature: g.feature,
      whyMissing: g.whyMissing,
      whatYouGetInstead: g.whatYouGetInstead,
      productChange: g.productChange === 'reduced' ? 'reduced' : 'different_product',
      ...(g.confirmedByUser === true ? { confirmedByUser: true } : {}),
    });
  }
  return gaps;
}

function gapChoicesOf(raw: unknown): GapChoice[] | null {
  if (!Array.isArray(raw)) return null;
  const choices = (raw.slice(0, 4) as Record<string, unknown>[])
    .filter((c) => c && isShortText(c.id) && isShortText(c.label) && isShortText(c.reply))
    .map((c) => ({ id: c.id as string, label: c.label as string, reply: c.reply as string }));
  return choices.length > 0 ? choices : null;
}

// How a generator subprocess gets run - argv array, never a shell, and
// cancellable - lives in lib/generator-runs.ts. It used to be a promisified
// execFile right here; it moved so that POST /api/projects/[slug]/cancel can
// reach the running child and kill its process group.
//
// What a cancelled run means for this route: nothing is persisted. Every
// branch below writes the conversation and status only after a run returns,
// so a CancelledError leaves the project exactly as it was - no user message
// saved, no status change. That is why each catch checks for it first,
// before the normal failure handling that would otherwise record a 'failed'
// status and put an error message in the conversation.
const CANCELLED_RESPONSE = { type: 'cancelled' as const };

// The message goes on a generator command line (argv) and into model prompts.
// Long enough for any real request, far below the OS argument-size limit.
// 20,000: a detailed written brief (sections, data shapes, scenarios) runs to
// 6-8 thousand characters, and 4,000 forced creators to split it by hand.
const MAX_MESSAGE_LENGTH = 20000;

// One chat turn at a time per project. Two concurrent turns used to start two
// generators on the same directory and session file, and each then rewrote
// `messages` from its own stale copy, losing one turn (ISS-0008).
//
// The lock lives in the row, on existing columns: a non-null progress_stage
// means a turn is in flight, and updated_at is the holder's token, so a
// release can only clear its own lock. Nothing else writes updated_at while
// the lock is held: the APK claim requires the lock to be free, a build's
// final write requires 'building_apk' (which taking the lock excludes), and
// the rename route does not touch it. Staleness: CHAT_LOCK_STALE_MS in
// lib/generator-runs.ts.
// Written as the lock. One of the UI's conversational stages
// (CONVERSATIONAL_STAGES in project-workspace.tsx), so taking the lock does
// not look like code generation has started.
const LOCK_STAGE = '생각하고 있어요...';

// V0.2: a finished project can be modified, not just generated.
//
// 'apk_failed' counts as modifiable: only the APK build failed, the app
// itself built and previews fine. It used to be blocked, which meant one
// failed APK build permanently bricked a working project.
//
// Also what decides which daily limit a turn counts against: a turn on a
// modifiable project is a modification; any other turn is a question (a
// discovery model call), and additionally a generation once it actually
// starts building (see runGenerator in handleTurn).
const MODIFIABLE_STATUSES = ['ready', 'ready_with_apk', 'apk_failed'];

// progress_stage values a pre-build turn writes before any building starts:
// the lock itself, and freeform-analyze.js's discovery stages
// (generator/freeform-analyze.js, analyze.js). Any other stage left on the
// row when a pre-build turn ends means freeform.js / generate.js got as far
// as building - the expensive part - so the turn counts as a generation even
// if it then failed or was cancelled. Must follow those scripts' setProgress
// calls.
const PRE_BUILD_STAGES = new Set([LOCK_STAGE, '대화를 이어가고 있어요...', '지금까지 얘기한 내용을 정리하고 있어요...']);

type ProjectRow = {
  status: string;
  mode: string;
  app_name: string | null;
  messages: ChatMsg[] | null;
  preview_version: number | null;
};

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // The slug goes on a generator command line and from there into a project
  // directory and a SQL table prefix - reject it before any DB or spawn.
  if (!isValidSlug(slug)) return NextResponse.json({ error: 'Invalid project slug' }, { status: 400 });

  const body = await request.json().catch(() => null);
  const rawMessage: unknown = body?.message;
  const message = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  // A NUL byte cannot be passed in argv at all - spawn throws on it.
  if (!message || message.includes('\0')) {
    return NextResponse.json({ error: '메시지를 입력해주세요.' }, { status: 400 });
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return NextResponse.json(
      { error: `메시지는 ${MAX_MESSAGE_LENGTH}자까지 보낼 수 있어요. 조금 줄여서 다시 보내주세요.` },
      { status: 400 }
    );
  }

  // A choice button's structured answer to a core-gap confirmation
  // (generator/lib/core-gaps.js): only these three ids exist, anything else
  // is ignored - typed text never counts as a choice.
  const gapChoice = typeof body?.gapChoice === 'string' && GAP_CHOICE_IDS.includes(body.gapChoice) ? body.gapChoice : null;

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const userId = userData.user.id;
  const user: UsageUser = { id: userId, email: userData.user.email };

  // The creator's generation model, if they picked one (model picker).
  // Validated against the catalogue before any usage claim or lock. Absent
  // means the platform default (lib/model-catalog.ts) when it is available,
  // else the generator's own default; the default is passed like a choice
  // but not stored as the project's model.
  let generationModel: string | null = null;
  const explicitModel = body?.model !== undefined && body?.model !== null && body?.model !== '';
  if (explicitModel) {
    const checked = await checkRequestedModel(body.model);
    if (!checked.ok) return NextResponse.json({ error: checked.message }, { status: checked.status });
    generationModel = checked.model.id;
  } else {
    generationModel = await resolveDefaultModel();
  }

  if (isAccountDeleting(userId)) return NextResponse.json({ error: ACCOUNT_DELETING_MESSAGE }, { status: 409 });

  // Ownership: RLS-scoped read with the user's own session. Every write in
  // this route goes through projectWriter (the service-role client once the
  // key is set), which RLS does not restrict, so each is also filtered on
  // user_id.
  const { data: current } = await supabase.from('platform_projects').select('status').eq('slug', slug).maybeSingle();
  if (!current) return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  const writer = projectWriter(supabase);
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 });

  // Only a build genuinely in flight is blocked. A build whose process died
  // without reporting (host restart, crash) used to leave the row here for
  // good, blocking chat; past APK_BUILD_STALE_MS it now counts as failed.
  //
  // 'failed' is deliberately NOT blocked. A failed generation persisted
  // nothing, so there is nothing unsafe about continuing - and blocking it
  // was the whole reason a single non-deterministic failure forced the user
  // to abandon the project and re-explain everything in a new one. The
  // request falls through to the normal generation path below, which picks
  // the discovery conversation back up (freeform-analyze.js keeps its
  // session file on failure now).
  if (current.status === 'building_apk' && !(await expireStaleApkBuild(writer, userId, slug))) {
    return NextResponse.json({
      type: 'unsupported',
      message: 'APK 빌드가 진행 중이라 지금은 수정할 수 없습니다. 빌드가 끝난 후 다시 시도해주세요.',
    });
  }

  // Caps on turns running at once (lib/usage-limits.ts): server-wide, and
  // per user so that one account cannot hold every server slot. Held until
  // this request finishes - which, for a cancelled run, is when the child
  // has actually exited.
  const slot = reserveTurnSlot(userId, maxConcurrentGenerations(), maxConcurrentTurnsPerUser());
  if (!slot.ok) {
    return NextResponse.json(
      { error: slot.reason === 'user' ? USER_BUSY_MESSAGE : SERVER_BUSY_MESSAGE },
      { status: 429 }
    );
  }

  try {
    // Take the lock with one conditional update; only the request whose
    // update matched the row proceeds. The row it returns is read under the
    // lock, so the conversation this turn appends to is current.
    const lockedAt = new Date().toISOString();
    const { data: locked, error: lockError } = await writer
      .from('platform_projects')
      .update({ progress_stage: LOCK_STAGE, updated_at: lockedAt })
      .eq('slug', slug)
      .eq('user_id', userId)
      .neq('status', 'building_apk')
      .or(chatLockFreeFilter())
      .select('status, mode, app_name, messages, preview_version');
    if (lockError) {
      console.error(`chat lock for ${slug} failed:`, lockError.message);
      return NextResponse.json({ error: '요청을 시작하지 못했어요. 잠시 후 다시 시도해주세요.' }, { status: 500 });
    }
    if (!locked || locked.length !== 1) {
      return NextResponse.json(
        { error: '이 프로젝트에서 이미 다른 요청을 처리하고 있어요. 끝난 뒤에 다시 보내주세요.' },
        { status: 409 }
      );
    }
    const project = locked[0] as ProjectRow;
    // The project's model is the creator's latest choice (the default the
    // picker shows next time). Tolerates the column not existing yet.
    if (explicitModel && generationModel) await saveProjectModel(writer, slug, userId, generationModel);

    try {
      // Counted here, under the lock and right before the generator starts:
      // the model call is what costs, whether or not the turn then succeeds.
      // A pre-build turn may end up building, so it claims a generation up
      // front as well as the question - claimed, not just checked, so that
      // accounts sharing a usage key cannot together slip past the limit.
      // runGenerator (handleTurn) gives the generation back if the turn
      // ends without building.
      const preBuild = !MODIFIABLE_STATUSES.includes(project.status);
      let generationEventId: number | null = null;
      if (preBuild) {
        const generation = await claimUsage(user, 'generation', slug);
        if (!generation.ok) return NextResponse.json({ error: generation.message }, { status: generation.status });
        generationEventId = generation.eventId;
      }
      const usage = await claimUsage(user, preBuild ? 'question' : 'modification', slug);
      if (!usage.ok) {
        await releaseUsage(generationEventId);
        return NextResponse.json({ error: usage.message }, { status: usage.status });
      }

      // Checked again in the same synchronous step that spawns the
      // generator (handleTurn runs up to the spawn without awaiting), so a
      // turn either is already registered when account deletion cancels the
      // user's runs, or sees the marker here and never starts.
      if (isAccountDeleting(userId)) {
        await releaseUsage(usage.eventId);
        await releaseUsage(generationEventId);
        return NextResponse.json({ error: ACCOUNT_DELETING_MESSAGE }, { status: 409 });
      }
      return await handleTurn({ db: writer, user, slug, message, gapChoice, project, lockedAt, preBuild, usageEventId: usage.eventId, generationEventId, generationModel });
    } finally {
      // Every exit path, including a throw or a cancel. Matching on our own
      // updated_at means a lock taken by a later request is left alone.
      await writer
        .from('platform_projects')
        .update({ progress_stage: null })
        .eq('slug', slug)
        .eq('user_id', userId)
        .eq('updated_at', lockedAt);
    }
  } finally {
    slot.release();
  }
}

type Turn = {
  /** The project writer (see POST). */
  db: SupabaseClient;
  user: UsageUser;
  slug: string;
  message: string;
  /** The structured choice a gap-confirmation button sent, or null. */
  gapChoice: string | null;
  project: ProjectRow;
  /** The lock token: every write below is conditional on it still being ours. */
  lockedAt: string;
  preBuild: boolean;
  usageEventId: number | null;
  /** The generation claimed up front for a pre-build turn (null otherwise). */
  generationEventId: number | null;
  /** The validated model choice, or null for the generator's default. */
  generationModel: string | null;
};

type UsageEntry = { model?: unknown; requestedModel?: unknown; role?: unknown };

// The generator reports every model call in `llmUsage` (RESULT_JSON) and in an
// LLM_USAGE_JSON line on exit. Not metered yet - logged, so it is not lost.
function usageFrom(result: Record<string, unknown> | null, output?: string): UsageEntry[] {
  if (result && Array.isArray(result.llmUsage)) return result.llmUsage as UsageEntry[];
  const line = (output ?? '').split('\n').reverse().find((l) => l.startsWith('LLM_USAGE_JSON:'));
  if (!line) return [];
  try {
    const entries = JSON.parse(line.slice('LLM_USAGE_JSON:'.length));
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

/**
 * What to show as the model that produced a result: the last generation-role
 * call's served model, and the requested one when they differ (Claude's
 * server-side refusal fallback can answer with another model). Null when no
 * generation call was made (a question turn).
 */
async function servedModelLabel(usage: UsageEntry[]): Promise<string | null> {
  const last = [...usage].reverse().find((e) => e.role === 'generation' && typeof e.model === 'string');
  if (!last) return null;
  const served = await modelDisplayName(last.model as string);
  if (typeof last.requestedModel === 'string' && last.requestedModel !== last.model) {
    return `${served} (${await modelDisplayName(last.requestedModel)} 대신 응답)`;
  }
  return served;
}

/** { turns: string[], omittedTurns } as the generator reports it, or null. */
function userRequestOf(raw: unknown): { turns: string[]; omittedTurns: number } | null {
  const r = raw as { turns?: unknown; omittedTurns?: unknown } | null | undefined;
  if (!r || typeof r !== 'object' || !Array.isArray(r.turns) || r.turns.length === 0) return null;
  if (!r.turns.every((t) => typeof t === 'string')) return null;
  const omitted = typeof r.omittedTurns === 'number' && Number.isInteger(r.omittedTurns) && r.omittedTurns >= 0 ? r.omittedTurns : 0;
  return { turns: r.turns as string[], omittedTurns: omitted };
}

// The caller holds the lock and has established that `user` owns `slug`.
//
// Every row write is conditional on updated_at = lockedAt, like the lock's
// claim and release: if this turn ran past CHAT_LOCK_STALE_MS and another
// request took the lock over, this turn's late writes land nowhere instead
// of overwriting the newer turn's conversation.
async function handleTurn({ db, user, slug, message, gapChoice, project, lockedAt, preBuild, usageEventId, generationEventId, generationModel }: Turn) {
  const userId = user.id;
  const existingMessages = (project.messages ?? []) as ChatMsg[];

  // Every generator run of this turn goes through here, for the usage
  // ledger: a run that could not even be started gives its events back; a
  // pre-build turn keeps its generation claim only if it got as far as
  // building, whether it then succeeded, failed or was cancelled.
  const buildStarted = async (): Promise<boolean> => {
    const { data } = await db
      .from('platform_projects')
      .select('progress_stage')
      .eq('slug', slug)
      .eq('user_id', userId)
      .maybeSingle();
    const stage = (data?.progress_stage as string | null | undefined) ?? null;
    return stage !== null && !PRE_BUILD_STAGES.has(stage);
  };
  // Set by runGenerator: the model that produced this turn's result, for the
  // message and the response.
  let servedModel: string | null = null;
  const aiMessage = (text: string, extra: Partial<ChatMsg> = {}): ChatMsg =>
    servedModel ? { role: 'ai', text, model: servedModel, ...extra } : { role: 'ai', text, ...extra };
  const runGenerator = async (script: string, extraArgs: string[] = []): Promise<Record<string, unknown>> => {
    let result: Record<string, unknown>;
    try {
      result = await runGeneratorScript(script, slug, message, userId, generationModel, extraArgs);
    } catch (err) {
      const usage = usageFrom(null, (err as { stdout?: string }).stdout);
      if (usage.length) console.info(`[platform] llmUsage ${slug} (${script}, failed): ${JSON.stringify(usage)}`);
      if (err instanceof GeneratorStartError) {
        await releaseUsage(usageEventId);
        await releaseUsage(generationEventId);
      } else if (preBuild && !(await buildStarted())) {
        await releaseUsage(generationEventId);
      }
      throw err;
    }
    if (preBuild && result.type !== 'freeform_discovery_complete' && result.type !== 'spec') {
      await releaseUsage(generationEventId);
    }
    const usage = usageFrom(result);
    if (usage.length) console.info(`[platform] llmUsage ${slug} (${script}): ${JSON.stringify(usage)}`);
    servedModel = await servedModelLabel(usage);
    return result;
  };

  // Freeform (experimental, generator/freeform-analyze.js -> freeform.js) is
  // a completely separate path from the template pipeline - no modification
  // support yet (modify.js assumes the template's types/services/screen
  // file layout, which freeform output doesn't follow). See ROADMAP.md.
  // Unlike the old single-shot version, freeform now has its own discovery
  // conversation (freeform-analyze.js) before any code gets generated - it
  // only calls freeform.js once the conversation resolves what the app
  // actually needs (including whether it needs auth at all).
  if (project.mode === 'freeform') {
    // Freeform apps are now modifiable too, via their own script: modify.js
    // cannot serve them because it assumes the template's fixed three-file
    // layout and a spec file on disk, neither of which a freeform app has.
    if (MODIFIABLE_STATUSES.includes(project.status)) {
      // Wrapped, unlike before: this call sat outside any try, so a crashing
      // freeform-modify.js became an unhandled rejection and Next.js returned
      // a 500 HTML page, which the frontend's res.json() could only report as
      // "서버와 연결이 끊겼어요". It also has to catch CancelledError now.
      let result: Record<string, unknown>;
      try {
        result = await runGenerator('freeform-modify.js');
      } catch (err) {
        if (err instanceof CancelledError) return NextResponse.json(CANCELLED_RESPONSE);
        const raw = diagnosticText(err as { stdout?: string; message?: string });
        const note = toUserMessage(raw);
        const messages: ChatMsg[] = [
          ...existingMessages,
          { role: 'user', text: message },
          { role: 'ai', text: note },
        ];
        // Status is deliberately untouched: the app still builds and runs,
        // because freeform-modify.js rolls back on any failure. Marking it
        // 'failed' would block further modification of a working app.
        await db
          .from('platform_projects')
          .update({ messages, progress_stage: null, last_error: raw })
          .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({ type: 'failed', message: note });
      }
      const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }];

      if (result.type === 'declined') {
        messages.push({ role: 'ai', text: result.reason as string });
        await db.from('platform_projects').update({ messages, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({ type: 'declined', message: result.reason });
      }
      if (result.type === 'rolled_back') {
        messages.push({ role: 'ai', text: result.message as string });
        await db.from('platform_projects').update({ messages, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({ type: 'rolled_back', message: result.message });
      }
      // type === 'applied'
      messages.push(aiMessage(result.note as string));
      const previewVersion = (project.preview_version ?? 0) + 1;
      await db
        .from('platform_projects')
        .update({ messages, preview_version: previewVersion, progress_stage: null })
        .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
      return NextResponse.json({ type: 'modified', note: result.note, previewVersion, model: servedModel });
    }

    const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }];
    try {
      // A choice counts only while a confirmation is open in this
      // project's conversation (the generator checks its own state again).
      const openChoice = gapChoice && openGapIndex(existingMessages) >= 0 ? gapChoice : null;
      const result = await runGenerator('freeform-analyze.js', openChoice ? [`--gap-choice=${openChoice}`] : []);

      if (result.type === 'question') {
        const questionGaps = coreGapsOf(result.coreGaps);
        const gapChoices = gapChoicesOf(result.gapChoices);
        markGapResolved(messages, result.gapChoiceUsed);
        messages.push({
          role: 'ai',
          text: result.question as string,
          ...(questionGaps && questionGaps.length > 0 ? { coreGaps: questionGaps } : {}),
          ...(gapChoices ? { gapChoices } : {}),
        });
        await db.from('platform_projects').update({ status: 'chatting', messages, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({
          type: 'question',
          question: result.question,
          ...(typeof result.gapChoiceUsed === 'string' ? { gapChoiceUsed: result.gapChoiceUsed } : {}),
          ...(questionGaps && questionGaps.length > 0 ? { coreGaps: questionGaps } : {}),
          ...(gapChoices ? { gapChoices } : {}),
        });
      }

      // type === 'freeform_discovery_complete'
      const generateOk = result.generateOk as boolean;
      markGapResolved(messages, result.gapChoiceUsed);

      // What the discovery conversation actually agreed on, persisted so
      // anything later can answer "what was this app supposed to do?". It
      // used to live only inside the generator process and get thrown away,
      // which is why a freeform project could be generated but never
      // modified. Shaped so it cannot be mistaken for a template spec (which
      // has resource/screen) - freeform-modify.js keys off `mode`.
      // Device link (lib/device-link.ts): the payload contract the discovery
      // agreed on is kept in spec.deviceFeed, together with what an earlier
      // build recorded about the app's device (so a rebuild keeps it). A
      // rebuild without a contract still keeps a feed whose device may
      // exist: deletion relies on it to remove that device.
      const contract = sanitizeContract((result.deviceFeed as { contract?: unknown } | null | undefined)?.contract);
      const priorSpec = (await readProjectSpec(db, userId, slug)).spec;
      const prior = deviceFeedOf(priorSpec);
      const deviceFeed: DeviceFeed | null = contract ? { ...(prior ?? {}), contract } : mayHaveDevice(prior) ? prior : null;
      // The user's own request turns, verbatim (generator freeform-analyze
      // RESULT_JSON.userRequest = { turns, omittedTurns }): the modify path
      // reads them from the spec so later changes keep honouring the user's
      // words. User content - stored server-only like the rest of spec, never
      // logged. A result without it (older generator) keeps what was stored.
      const userRequest = userRequestOf(result.userRequest) ?? userRequestOf(priorSpec?.userRequest);
      // What the user was told the app will not do (and, for a different_product
      // gap, confirmed): kept in the spec so a modification and a later "this
      // is possible now" upgrade can find it. A result without it keeps what
      // was stored.
      const builtGaps = coreGapsOf(result.coreGaps) ?? coreGapsOf(priorSpec?.coreGaps) ?? [];
      const freeformSpec = {
        mode: 'freeform' as const,
        appName: (result.appName as string) ?? project.app_name ?? null,
        description: (result.description as string) ?? null,
        requirementState: result.requirementState ?? null,
        userRequest,
        ...(builtGaps.length > 0 ? { coreGaps: builtGaps } : {}),
        ...(deviceFeed ? { deviceFeed } : {}),
      };

      if (!generateOk) {
        const note = toUserMessage(result.error);
        messages.push(aiMessage(note));
        // last_error is a diagnosis-only side channel (never shown to the
        // user directly) - freeform's creative generation step can fail
        // non-deterministically (e.g. a large/complex app's JSON response
        // gets truncated or malformed), and without this, reproducing a
        // failure means digging through the DB by hand every time.
        await db
          .from('platform_projects')
          // The spec is saved even on failure: the intent is still worth
          // keeping, for a retry and for diagnosis.
          .update({
            status: 'failed',
            messages,
            progress_stage: null,
            last_error: (result.error as string) || null,
            spec: freeformSpec,
          })
          .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        // `error` is deliberately NOT returned: it is the generator's raw
        // failure text, it is already stored in last_error, and the frontend
        // would render it verbatim in the conversation.
        return NextResponse.json({
          type: 'spec',
          generateOk: false,
          note,
          appName: project.app_name,
          model: servedModel,
        });
      }

      // A finished device app gets its device registered now, still under
      // the lock (the write below releases it); issueDevice records the
      // outcome in spec.deviceFeed itself, so it survives even if the write
      // below matches no row. An app that already has its device keeps it.
      // The key and the code go to the browser in this response only -
      // never into the row.
      let device: Record<string, unknown> | null = null;
      if (deviceFeed && contract && !deviceFeed.provisionedAt) {
        const outcome = await issueDevice(db, userId, slug, deviceFeed);
        // Mutated in place: freeformSpec above holds this same object.
        if (outcome.feedPatch) Object.assign(deviceFeed, outcome.feedPatch);
        device =
          outcome.kind === 'issued'
            ? { issued: outcome.secrets }
            : { issue: outcome.kind, message: outcome.message, ...(outcome.reason ? { reason: outcome.reason } : {}) };
      }

      const note = (result.note as string) || '앱이 생성됐습니다.';
      messages.push(aiMessage(note, builtGaps.length > 0 ? { coreGaps: builtGaps } : {}));
      const appName = project.app_name || (result.appName as string);
      await db
        .from('platform_projects')
        .update({
          app_name: appName,
          status: 'ready',
          messages,
          progress_stage: null,
          last_error: null,
          spec: freeformSpec,
        })
        .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
      return NextResponse.json(
        {
          type: 'spec',
          appName,
          note,
          generateOk: true,
          ...(typeof result.gapChoiceUsed === 'string' ? { gapChoiceUsed: result.gapChoiceUsed } : {}),
          model: servedModel,
          ...(builtGaps.length > 0 ? { coreGaps: builtGaps } : {}),
          ...(deviceFeed ? { deviceFeed: publicFeed(deviceFeed), device } : {}),
        },
        deviceFeed ? { headers: { 'Cache-Control': 'no-store' } } : undefined
      );
    } catch (err) {
      // Checked before anything is written: a cancelled run must not leave
      // the project marked 'failed', which would make the chat treat it as a
      // broken generation on the next turn.
      if (err instanceof CancelledError) return NextResponse.json(CANCELLED_RESPONSE);
      // The raw text goes to last_error (diagnosis only); the user gets a
      // sentence they can act on. See lib/user-errors.ts.
      const raw = diagnosticText(err as { stdout?: string; message?: string });
      const note = toUserMessage(raw);
      messages.push({ role: 'ai', text: note });
      await db
        .from('platform_projects')
        .update({ status: 'failed', messages, progress_stage: null, last_error: raw })
        .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
      return NextResponse.json({
        type: 'spec',
        generateOk: false,
        note,
        appName: project.app_name,
      });
    }
  }

  try {
    if (MODIFIABLE_STATUSES.includes(project.status)) {
      const result = await runGenerator('modify.js');
      const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }];

      if (result.type === 'declined') {
        messages.push({ role: 'ai', text: result.reason as string });
        await db.from('platform_projects').update({ messages, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({ type: 'declined', message: result.reason });
      }
      if (result.type === 'rolled_back') {
        messages.push({ role: 'ai', text: result.message as string });
        await db.from('platform_projects').update({ messages, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({ type: 'rolled_back', message: result.message });
      }
      // type === 'applied'
      messages.push(aiMessage(result.note as string));
      // Bump the preview's cache-busting token so the iframe reloads the
      // freshly rebuilt static export instead of a stale cached version.
      const previewVersion = (project.preview_version ?? 0) + 1;
      await db.from('platform_projects').update({ messages, preview_version: previewVersion, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
      return NextResponse.json({ type: 'modified', note: result.note, previewVersion, model: servedModel });
    }

    // Not yet generated - normal requirement-analysis flow.
    const result = await runGenerator('analyze.js');

    if (result.type === 'question') {
      const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }, { role: 'ai', text: result.question as string }];
      await db.from('platform_projects').update({ status: 'chatting', messages, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
      return NextResponse.json({ type: 'question', question: result.question });
    }

    // type === 'spec'
    const spec = result.spec as { appName: string };
    const generateOk = result.generateOk as boolean;
    const aiText = (result.note as string) || (generateOk ? '앱이 생성됐습니다.' : '생성 중 오류가 발생했습니다.');
    const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }, aiMessage(aiText)];
    // Don't clobber a name the user picked at project creation (see PROBLEM.md
    // #2 "새 프로젝트" naming) - only fall back to the AI's name if none was set.
    const appName = project.app_name || spec.appName;
    // A device the project may still hold stays recorded (deletion removes it).
    const keptFeed = deviceFeedOf((await readProjectSpec(db, userId, slug)).spec);
    await db
      .from('platform_projects')
      .update({
        app_name: appName,
        spec: mayHaveDevice(keptFeed) ? { ...spec, deviceFeed: keptFeed } : spec,
        status: generateOk ? 'ready' : 'failed',
        messages,
        progress_stage: null,
      })
      .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);

    return NextResponse.json({ type: 'spec', appName, note: result.note, generateOk, model: servedModel });
  } catch (err) {
    if (err instanceof CancelledError) return NextResponse.json(CANCELLED_RESPONSE);
    // This is the branch that used to put a GoogleGenerativeAI stack trace -
    // absolute server paths and all - straight into the conversation. The
    // raw text is persisted for diagnosis; the response carries one sentence.
    const raw = diagnosticText(err as { stdout?: string; message?: string });
    const note = toUserMessage(raw);
    const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }, { role: 'ai', text: note }];
    await db
      .from('platform_projects')
      .update({ messages, progress_stage: null, last_error: raw })
      .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
    return NextResponse.json({ type: 'failed', message: note }, { status: 200 });
  }
}

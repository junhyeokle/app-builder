import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { ACCOUNT_DELETING_MESSAGE, isAccountDeleting } from '@/lib/account-marker';
import { isValidSlug } from '@/lib/generated-projects';
import { checkRequestedModel } from '@/lib/model-catalog';
import { saveProjectModel } from '@/lib/project-model';
import { deviceFeedOf, mayHaveDevice, readProjectSpec } from '@/lib/device-link';
import {
  coreGapsOf,
  failureMessage,
  GAP_CHOICE_IDS,
  isShortText,
  LOCK_STAGE,
  markGapResolved,
  openGapIndex,
  PRE_BUILD_STAGES,
  recentHistory,
  servedModelLabel,
  usageFrom,
  userRequestOf,
  withJsonFile,
  withSheetFile,
  type ChatMsg,
  type GapChoice,
} from '@/lib/chat-turns';
import { validateSheet } from '@/lib/design-sheet';
import { loadMoods } from '@/lib/sheet-moods';
import { ensureDashboardSpec } from '@/lib/dashboard-spec';
import { diagnosticText, scrubSecrets } from '@/lib/user-errors';
import {
  CancelledError,
  chatLockFreeFilter,
  expireStaleApkBuild,
  GeneratorStartError,
  lockRefusal,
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
// lib/generator-runs.ts; the stage written as the lock: LOCK_STAGE in
// lib/chat-turns.ts.
//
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
  if (!isValidSlug(slug)) return NextResponse.json({ error: '잘못된 프로젝트 주소예요.' }, { status: 400 });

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
  if (!userData.user) return NextResponse.json({ error: '로그인이 필요해요.' }, { status: 401 });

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
    // The picker always shows a model and sends it. A request without one is
    // refused: nothing is ever generated with a model nobody saw selected.
    return NextResponse.json({ error: '모델 목록을 불러오지 못했어요. 새로고침한 뒤 모델을 확인하고 다시 보내 주세요.' }, { status: 400 });
  }

  if (isAccountDeleting(userId)) return NextResponse.json({ error: ACCOUNT_DELETING_MESSAGE }, { status: 409 });

  // Ownership: RLS-scoped read with the user's own session. Every write in
  // this route goes through projectWriter (the service-role client once the
  // key is set), which RLS does not restrict, so each is also filtered on
  // user_id.
  const { data: current } = await supabase.from('platform_projects').select('status').eq('slug', slug).maybeSingle();
  if (!current) return NextResponse.json({ error: '프로젝트를 찾지 못했어요.' }, { status: 404 });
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
      .or(chatLockFreeFilter(slug))
      .select('status, mode, app_name, messages, preview_version');
    if (lockError) {
      console.error(`chat lock for ${slug} failed:`, lockError.message);
      return NextResponse.json({ error: '요청을 시작하지 못했어요. 잠시 후 다시 시도해주세요.' }, { status: 500 });
    }
    if (!locked || locked.length !== 1) {
      return NextResponse.json(
        await lockRefusal(writer, userId, slug, '이 프로젝트에서 이미 다른 요청을 처리하고 있어요. 끝난 뒤에 다시 보내주세요.'),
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
      // A template pre-build turn may end up building, so it claims a
      // generation up front as well as the question - claimed, not just
      // checked, so that accounts sharing a usage key cannot together slip
      // past the limit. runGenerator (handleTurn) gives the generation back
      // if the turn ends without building. A freeform turn never builds: it
      // ends in a question or a design sheet, and the build is its own
      // request (POST /api/projects/[slug]/build), which claims the generation.
      const preBuild = !MODIFIABLE_STATUSES.includes(project.status);
      let generationEventId: number | null = null;
      if (preBuild && project.mode !== 'freeform') {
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
    if (preBuild && result.type !== 'spec') {
      await releaseUsage(generationEventId);
    }
    const usage = usageFrom(result);
    if (usage.length) console.info(`[platform] llmUsage ${slug} (${script}): ${JSON.stringify(usage)}`);
    servedModel = await servedModelLabel(usage);
    return result;
  };

  // A message to a built app is first read by the chat model
  // (generator/post-build-chat.js): a question or a comment is answered
  // there - no code change, no build check, no new preview version - and
  // only a change request goes on to the modification pipeline. Before, every
  // such message ran a full modification: a plain question paid for a
  // generation call and a build, bumped preview_version and committed an
  // empty "Modification", or failed with the generic error.
  // Returns the reply, or null for a change (also when the classification
  // itself could not run: the modification pipeline is what ran before).
  // Throws a CancelledError, and the script's error when it is a model
  // configuration error (LLM_CONFIG: no chat model / no key): that fails the
  // turn with a message naming the setting (lib/user-errors.ts) instead of
  // turning every question into a paid modification.
  const answerOf = async (historyFile: string): Promise<string | null> => {
    let result: Record<string, unknown>;
    try {
      result = await runGeneratorScript('post-build-chat.js', slug, message, userId, generationModel, [`--history-file=${historyFile}`]);
    } catch (err) {
      if (err instanceof CancelledError) throw err;
      if (/LLM_CONFIG/.test(diagnosticText(err as { stdout?: string; stderr?: string; message?: string }))) throw err;
      console.error(`[platform] post-build-chat ${slug} failed, treated as a change:`, diagnosticText(err as { stdout?: string; message?: string }).slice(-500));
      return null;
    }
    const usage = usageFrom(result);
    if (usage.length) console.info(`[platform] llmUsage ${slug} (post-build-chat.js): ${JSON.stringify(usage)}`);
    return result.type === 'answer' && typeof result.reply === 'string' && result.reply.trim() ? result.reply : null;
  };
  // A turn that ended as an answer counts as a question, not a modification
  // - unless the question limit is reached, then the claim stays as it was.
  const countAsQuestion = async () => {
    const question = await claimUsage(user, 'question', slug);
    if (question.ok) await releaseUsage(usageEventId);
  };
  // The answer is stored and returned as a 'question' turn with the
  // project's current status, which the workspace shows as a plain reply
  // without touching the preview.
  const saveAnswer = async (reply: string) => {
    const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }, { role: 'ai', text: reply }];
    await db.from('platform_projects').update({ messages, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
    await countAsQuestion();
    return NextResponse.json({ type: 'question', question: reply, status: project.status });
  };

  // Freeform (experimental, generator/freeform-analyze.js -> freeform.js) is
  // a completely separate path from the template pipeline - no modification
  // support yet (modify.js assumes the template's types/services/screen
  // file layout, which freeform output doesn't follow). See ROADMAP.md.
  // Unlike the old single-shot version, freeform now has its own discovery
  // conversation (freeform-analyze.js) before any code gets generated. When
  // the conversation resolves what the app actually needs, it ends in a
  // design sheet (--plan, status 'planned'), which the creator checks and
  // edits (POST .../sheet); the build starts only from the sheet
  // (POST .../build). Further messages while planned change the sheet.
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
        result = await withJsonFile(recentHistory(existingMessages), async (historyFile) => {
          const reply = await answerOf(historyFile);
          if (reply !== null) return { type: 'answer', reply };
          return runGenerator('freeform-modify.js', [`--history-file=${historyFile}`]);
        });
      } catch (err) {
        if (err instanceof CancelledError) return NextResponse.json(CANCELLED_RESPONSE);
        const raw = diagnosticText(err as { stdout?: string; message?: string });
        const failed = failureMessage(raw, 'modify');
        const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }, failed];
        // Status is deliberately untouched: the app still builds and runs,
        // because freeform-modify.js rolls back on any failure. Marking it
        // 'failed' would block further modification of a working app.
        await db
          .from('platform_projects')
          .update({ messages, progress_stage: null, last_error: raw })
          .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({ type: 'failed', message: failed.text, ...(failed.detail ? { detail: failed.detail } : {}) });
      }
      // A question after all: the classification, or freeform-modify.js
      // finding nothing to change (it answers in its note then).
      if (result.type === 'answer') return await saveAnswer(result.reply as string);
      const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }];

      if (result.type === 'declined') {
        messages.push({ role: 'ai', text: result.reason as string });
        await db.from('platform_projects').update({ messages, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({ type: 'declined', message: result.reason });
      }
      if (result.type === 'rolled_back') {
        // What actually went wrong: freeform-modify.js's detail names the
        // stage (FAILED_STAGE), so the message is the platform's stage
        // message (lib/user-errors.ts); without one, the generator's own sentence.
        const hasDetail = typeof result.detail === 'string' && result.detail !== '';
        const rolledBack: ChatMsg = hasDetail ? failureMessage(result.detail, 'modify') : { role: 'ai', text: result.message as string };
        messages.push(rolledBack);
        const detail = hasDetail ? { last_error: scrubSecrets(result.detail as string) } : {};
        await db.from('platform_projects').update({ messages, progress_stage: null, ...detail }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({ type: 'rolled_back', message: rolledBack.text, ...(rolledBack.detail ? { detail: rolledBack.detail } : {}) });
      }
      // type === 'applied'
      messages.push(aiMessage(result.note as string));
      const previewVersion = (project.preview_version ?? 0) + 1;
      await db
        .from('platform_projects')
        .update({ messages, preview_version: previewVersion, progress_stage: null })
        .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
      void ensureDashboardSpec(db, userId, slug).catch(() => undefined);
      return NextResponse.json({ type: 'modified', note: result.note, previewVersion, model: servedModel });
    }

    const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }];
    try {
      // The design sheet the creator has now (planned, or a build from it
      // failed): the turn is a change to it, and the generator gets it to
      // update. Anything else starts the conversation's own first sheet.
      const priorSpec = (await readProjectSpec(db, userId, slug)).spec;
      const moods = loadMoods();
      const priorSheet = ['planned', 'failed'].includes(project.status) ? validateSheet(priorSpec?.sheet, { moods }).sheet : null;
      const priorVersion = typeof priorSpec?.sheetVersion === 'number' && Number.isInteger(priorSpec.sheetVersion) ? priorSpec.sheetVersion : 0;
      // A choice counts only while a confirmation is open in this
      // project's conversation (the generator checks its own state again).
      const openChoice = gapChoice && openGapIndex(existingMessages) >= 0 ? gapChoice : null;
      const args = ['--plan', ...(openChoice ? [`--gap-choice=${openChoice}`] : [])];
      const result = priorSheet
        ? await withSheetFile(priorSheet, (file) => runGenerator('freeform-analyze.js', [...args, `--sheet-file=${file}`]))
        : await runGenerator('freeform-analyze.js', args);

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
        // A question while a sheet exists keeps the sheet on screen: what it
        // says is still what would be built.
        const status = priorSheet ? 'planned' : 'chatting';
        await db.from('platform_projects').update({ status, messages, progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
        return NextResponse.json({
          type: 'question',
          question: result.question,
          status,
          ...(typeof result.gapChoiceUsed === 'string' ? { gapChoiceUsed: result.gapChoiceUsed } : {}),
          ...(questionGaps && questionGaps.length > 0 ? { coreGaps: questionGaps } : {}),
          ...(gapChoices ? { gapChoices } : {}),
        });
      }

      if (result.type !== 'plan') throw new Error(`Unexpected result from freeform-analyze.js --plan: ${String(result.type)}`);
      // The generator checked the sheet; checked again here because it is
      // stored and rendered.
      const sheet = validateSheet(result.sheet, { moods }).sheet;
      if (!sheet) throw new Error('Design sheet could not be made: the generator returned an unusable sheet');
      markGapResolved(messages, result.gapChoiceUsed);
      const note = typeof result.note === 'string' && result.note ? result.note : '설계서를 만들었어요.';
      messages.push({ role: 'ai', text: note });

      // What the discovery agreed on, kept in the spec as before (a build
      // and a later modification read it), now with the sheet. The device
      // contract is recorded by the build; a feed whose device may already
      // exist is kept (deletion relies on it).
      const prior = deviceFeedOf(priorSpec);
      const builtGaps = coreGapsOf(result.coreGaps) ?? [];
      const sheetVersion = priorVersion + 1;
      const freeformSpec = {
        mode: 'freeform' as const,
        appName: sheet.appName,
        description: typeof result.description === 'string' ? result.description : null,
        requirementState: result.requirementState ?? null,
        userRequest: userRequestOf(result.userRequest) ?? userRequestOf(priorSpec?.userRequest),
        ...(builtGaps.length > 0 ? { coreGaps: builtGaps } : {}),
        ...(mayHaveDevice(prior) ? { deviceFeed: prior } : {}),
        sheet,
        sheetVersion,
        // The dashboard spec with the creator's arrangement (lib/dashboard-spec.ts).
        ...(priorSpec?.dashboard ? { dashboard: priorSpec.dashboard } : {}),
      };
      // The sheet's name wins: a rename asked for in the chat changes the
      // sheet, and the sidebar, top bar and dashboard read app_name.
      const appName = sheet.appName || project.app_name;
      await db
        .from('platform_projects')
        .update({ app_name: appName, status: 'planned', messages, progress_stage: null, last_error: null, spec: freeformSpec })
        .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
      return NextResponse.json({
        type: 'plan',
        note,
        appName,
        sheet,
        sheetVersion,
        ...(typeof result.gapChoiceUsed === 'string' ? { gapChoiceUsed: result.gapChoiceUsed } : {}),
      });
    } catch (err) {
      // Checked before anything is written: a cancelled run leaves the
      // project exactly as it was.
      if (err instanceof CancelledError) return NextResponse.json(CANCELLED_RESPONSE);
      // The raw text goes to last_error (diagnosis only); the user gets a
      // sentence they can act on. See lib/user-errors.ts. The status is left
      // alone: nothing was built, so nothing broke - the conversation (and a
      // sheet, if there is one) carries on.
      const raw = diagnosticText(err as { stdout?: string; message?: string });
      const failed = failureMessage(raw, 'plan');
      messages.push(failed);
      await db
        .from('platform_projects')
        .update({ messages, progress_stage: null, last_error: raw })
        .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
      return NextResponse.json({ type: 'failed', message: failed.text, ...(failed.detail ? { detail: failed.detail } : {}) });
    }
  }

  try {
    if (MODIFIABLE_STATUSES.includes(project.status)) {
      const reply = await withJsonFile(recentHistory(existingMessages), answerOf);
      if (reply !== null) return await saveAnswer(reply);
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
      void ensureDashboardSpec(db, userId, slug).catch(() => undefined);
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
    const storedSpec = (await readProjectSpec(db, userId, slug)).spec;
    const keptFeed = deviceFeedOf(storedSpec);
    // The dashboard spec with the creator's arrangement is kept too (lib/dashboard-spec.ts).
    const keptDashboard = storedSpec?.dashboard ? { dashboard: storedSpec.dashboard } : {};
    await db
      .from('platform_projects')
      .update({
        app_name: appName,
        spec: mayHaveDevice(keptFeed) ? { ...spec, ...keptDashboard, deviceFeed: keptFeed } : { ...spec, ...keptDashboard },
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
    // A modification (modify.js) rolls back on failure: say so, not "explain it differently".
    const failed = failureMessage(raw, MODIFIABLE_STATUSES.includes(project.status) ? 'modify' : 'plan');
    const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: message }, failed];
    await db
      .from('platform_projects')
      .update({ messages, progress_stage: null, last_error: raw })
      .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
    return NextResponse.json({ type: 'failed', message: failed.text, ...(failed.detail ? { detail: failed.detail } : {}) }, { status: 200 });
  }
}

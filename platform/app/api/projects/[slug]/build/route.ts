import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { ACCOUNT_DELETING_MESSAGE, isAccountDeleting } from '@/lib/account-marker';
import { isValidSlug } from '@/lib/generated-projects';
import { checkRequestedModel } from '@/lib/model-catalog';
import { saveProjectModel } from '@/lib/project-model';
import { deviceFeedOf, issueDevice, mayHaveDevice, publicFeed, readProjectSpec, sanitizeContract, type DeviceFeed } from '@/lib/device-link';
import { diagnosticText, scrubSecrets } from '@/lib/user-errors';
import {
  coreGapsOf,
  failureMessage,
  LOCK_STAGE,
  markGapResolved,
  PRE_BUILD_STAGES,
  servedModelLabel,
  usageFrom,
  userRequestOf,
  withSheetFile,
  type ChatMsg,
} from '@/lib/chat-turns';
import { validateSheet, type DesignSheet } from '@/lib/design-sheet';
import { loadMoods } from '@/lib/sheet-moods';
import { ensureDashboardSpec } from '@/lib/dashboard-spec';
import { CancelledError, chatLockFreeFilter, GeneratorStartError, lockRefusal, reserveTurnSlot, runGeneratorScript } from '@/lib/generator-runs';
import {
  claimUsage,
  maxConcurrentGenerations,
  maxConcurrentTurnsPerUser,
  releaseUsage,
  SERVER_BUSY_MESSAGE,
  USER_BUSY_MESSAGE,
  type UsageUser,
} from '@/lib/usage-limits';

// "이대로 만들기" on the design sheet: builds the app from the plan the
// discovery conversation agreed on (generator/freeform-analyze.js --build) and
// the sheet as the creator left it. The same lock, slot, usage and failure
// handling as a chat turn (app/api/projects/[slug]/chat): this is where a
// freeform generation is counted now - a plan turn is only a question.

// Statuses with a sheet to build from: planned, or a build from it failed.
const BUILDABLE_STATUSES = ['planned', 'failed'];
// What the conversation shows for the button press (the generator needs a
// message argument; --build does not read it).
const BUILD_REQUEST_TEXT = '설계서대로 만들어 주세요.';
const CANCELLED_RESPONSE = { type: 'cancelled' as const };
const NO_SHEET_MESSAGE = '만들 설계서를 찾지 못했어요. 대화에서 만들고 싶은 앱을 다시 말해 주세요.';
const NO_FEATURE_ON_MESSAGE = '켜 둔 기능이 없어요. 만들 기능을 하나 이상 켜 주세요.';

type ProjectRow = { status: string; mode: string; app_name: string | null; messages: ChatMsg[] | null; preview_version: number | null };

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isValidSlug(slug)) return NextResponse.json({ error: '잘못된 프로젝트 주소예요.' }, { status: 400 });
  const body = await request.json().catch(() => null);

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: '로그인이 필요해요.' }, { status: 401 });
  const userId = userData.user.id;
  const user: UsageUser = { id: userId, email: userData.user.email };

  // The generation model, exactly as the chat route takes it.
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

  // Ownership: RLS-scoped read with the user's own session; every write below
  // goes through the writer and is also filtered on user_id.
  const { data: current } = await supabase.from('platform_projects').select('status').eq('slug', slug).maybeSingle();
  if (!current) return NextResponse.json({ error: '프로젝트를 찾지 못했어요.' }, { status: 404 });
  const writer = projectWriter(supabase);
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 });
  if (!BUILDABLE_STATUSES.includes(current.status)) return NextResponse.json({ error: NO_SHEET_MESSAGE }, { status: 409 });

  const slot = reserveTurnSlot(userId, maxConcurrentGenerations(), maxConcurrentTurnsPerUser());
  if (!slot.ok) return NextResponse.json({ error: slot.reason === 'user' ? USER_BUSY_MESSAGE : SERVER_BUSY_MESSAGE }, { status: 429 });

  try {
    const lockedAt = new Date().toISOString();
    const { data: locked, error: lockError } = await writer
      .from('platform_projects')
      .update({ progress_stage: LOCK_STAGE, updated_at: lockedAt })
      .eq('slug', slug)
      .eq('user_id', userId)
      .in('status', BUILDABLE_STATUSES)
      .or(chatLockFreeFilter(slug))
      .select('status, mode, app_name, messages, preview_version');
    if (lockError) {
      console.error(`build lock for ${slug} failed:`, lockError.message);
      return NextResponse.json({ error: '만들기를 시작하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 });
    }
    if (!locked || locked.length !== 1) {
      return NextResponse.json(await lockRefusal(writer, userId, slug, '이 프로젝트에서 이미 다른 요청을 처리하고 있어요. 끝난 뒤에 다시 눌러 주세요.'), { status: 409 });
    }
    const project = locked[0] as ProjectRow;

    try {
      if (project.mode !== 'freeform') return NextResponse.json({ error: NO_SHEET_MESSAGE }, { status: 409 });
      const existingMessages = (project.messages ?? []) as ChatMsg[];
      // What cannot be made yet was settled in the conversation and is only
      // listed on the sheet: nothing there blocks a build (owner decision
      // 2026-12-11) - only a sheet with no feature switched on.
      const priorSpec = (await readProjectSpec(writer, userId, slug)).spec;
      const sheet = validateSheet(priorSpec?.sheet, { moods: loadMoods() }).sheet;
      if (!sheet) return NextResponse.json({ error: NO_SHEET_MESSAGE }, { status: 409 });
      if (!sheet.features.some((f) => f.on)) return NextResponse.json({ error: NO_FEATURE_ON_MESSAGE }, { status: 409 });

      if (explicitModel && generationModel) await saveProjectModel(writer, slug, userId, generationModel);
      const generation = await claimUsage(user, 'generation', slug);
      if (!generation.ok) return NextResponse.json({ error: generation.message }, { status: generation.status });
      // Checked again right before the spawn (see the chat route).
      if (isAccountDeleting(userId)) {
        await releaseUsage(generation.eventId);
        return NextResponse.json({ error: ACCOUNT_DELETING_MESSAGE }, { status: 409 });
      }
      return await runBuild({ db: writer, userId, slug, lockedAt, project, existingMessages, priorSpec, sheet, generationEventId: generation.eventId, generationModel });
    } finally {
      await writer.from('platform_projects').update({ progress_stage: null }).eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
    }
  } finally {
    slot.release();
  }
}

type Build = {
  db: SupabaseClient;
  userId: string;
  slug: string;
  lockedAt: string;
  project: ProjectRow;
  existingMessages: ChatMsg[];
  priorSpec: Record<string, unknown> | null;
  sheet: DesignSheet;
  generationEventId: number | null;
  generationModel: string | null;
};

// Every row write is conditional on the lock token (updated_at = lockedAt).
async function runBuild({ db, userId, slug, lockedAt, project, existingMessages, priorSpec, sheet, generationEventId, generationModel }: Build) {
  const messages: ChatMsg[] = [...existingMessages, { role: 'user', text: BUILD_REQUEST_TEXT }];
  const buildStarted = async (): Promise<boolean> => {
    const { data } = await db.from('platform_projects').select('progress_stage').eq('slug', slug).eq('user_id', userId).maybeSingle();
    const stage = (data?.progress_stage as string | null | undefined) ?? null;
    return stage !== null && !PRE_BUILD_STAGES.has(stage);
  };

  let result: Record<string, unknown>;
  try {
    result = await withSheetFile(sheet, (file) =>
      runGeneratorScript('freeform-analyze.js', slug, BUILD_REQUEST_TEXT, userId, generationModel, ['--build', `--sheet-file=${file}`])
    );
  } catch (err) {
    const usage = usageFrom(null, (err as { stdout?: string }).stdout);
    if (usage.length) console.info(`[platform] llmUsage ${slug} (build, failed): ${JSON.stringify(usage)}`);
    // The generation counts once freeform.js got as far as building.
    if (err instanceof GeneratorStartError || !(await buildStarted())) await releaseUsage(generationEventId);
    if (err instanceof CancelledError) return NextResponse.json(CANCELLED_RESPONSE);
    const raw = diagnosticText(err as { stdout?: string; message?: string });
    const failed = failureMessage(raw, 'build');
    messages.push(failed);
    // 'failed' keeps the sheet on screen with the button: the creator can
    // press it again, or change something first.
    await db
      .from('platform_projects')
      .update({ status: 'failed', messages, progress_stage: null, last_error: raw })
      .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
    return NextResponse.json({ type: 'spec', generateOk: false, note: failed.text, ...(failed.detail ? { detail: failed.detail } : {}), appName: project.app_name });
  }

  const usage = usageFrom(result);
  if (usage.length) console.info(`[platform] llmUsage ${slug} (build): ${JSON.stringify(usage)}`);
  const servedModel = await servedModelLabel(usage);
  const aiMessage = (text: string, extra: Partial<ChatMsg> = {}): ChatMsg =>
    servedModel ? { role: 'ai', text, model: servedModel, ...extra } : { role: 'ai', text, ...extra };
  const generateOk = result.generateOk === true;
  markGapResolved(messages, result.gapChoiceUsed);

  // What the conversation agreed on and the sheet it was built from, kept in
  // the spec: a later modification reads description / userRequest /
  // coreGaps, and the sheet stays viewable. Device link (lib/device-link.ts):
  // the agreed payload contract is kept in spec.deviceFeed with what an
  // earlier build recorded about the app's device; a rebuild without a
  // contract still keeps a feed whose device may exist (deletion relies on it).
  const contract = sanitizeContract((result.deviceFeed as { contract?: unknown } | null | undefined)?.contract);
  const prior = deviceFeedOf(priorSpec);
  const deviceFeed: DeviceFeed | null = contract ? { ...(prior ?? {}), contract } : mayHaveDevice(prior) ? prior : null;
  const builtGaps = coreGapsOf(result.coreGaps) ?? coreGapsOf(priorSpec?.coreGaps) ?? [];
  const freeformSpec = {
    mode: 'freeform' as const,
    appName: (result.appName as string) ?? sheet.appName,
    description: (result.description as string) ?? (priorSpec?.description as string | undefined) ?? null,
    requirementState: result.requirementState ?? priorSpec?.requirementState ?? null,
    userRequest: userRequestOf(result.userRequest) ?? userRequestOf(priorSpec?.userRequest),
    ...(builtGaps.length > 0 ? { coreGaps: builtGaps } : {}),
    ...(deviceFeed ? { deviceFeed } : {}),
    sheet,
    sheetVersion: typeof priorSpec?.sheetVersion === 'number' ? priorSpec.sheetVersion : 1,
    // The dashboard spec with the creator's arrangement (lib/dashboard-spec.ts): kept, re-proposed for the new build below.
    ...(priorSpec?.dashboard ? { dashboard: priorSpec.dashboard } : {}),
  };

  if (!generateOk) {
    const failed = failureMessage(result.error, 'build');
    messages.push(aiMessage(failed.text, failed.detail ? { detail: failed.detail } : {}));
    await db
      .from('platform_projects')
      .update({ status: 'failed', messages, progress_stage: null, last_error: result.error ? scrubSecrets(String(result.error)) : null, spec: freeformSpec })
      .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
    return NextResponse.json({ type: 'spec', generateOk: false, note: failed.text, ...(failed.detail ? { detail: failed.detail } : {}), appName: project.app_name, model: servedModel });
  }

  // A finished device app gets its device registered now, still under the
  // lock; the key and the code go to the browser in this response only.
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
  const appName = project.app_name || (result.appName as string) || sheet.appName;
  // A new preview_version: the preview's cache token and the dashboard's forVersion follow the new build.
  const previewVersion = (project.preview_version ?? 0) + 1;
  await db
    .from('platform_projects')
    .update({ app_name: appName, status: 'ready', messages, progress_stage: null, last_error: null, spec: freeformSpec, preview_version: previewVersion })
    .eq('slug', slug).eq('user_id', userId).eq('updated_at', lockedAt);
  // The app's dashboard for this build, proposed now (once per build, not
  // counted against daily limits) so it is ready when the creator opens it.
  void ensureDashboardSpec(db, userId, slug).catch(() => undefined);
  return NextResponse.json(
    {
      type: 'spec',
      appName,
      note,
      generateOk: true,
      previewVersion,
      model: servedModel,
      ...(builtGaps.length > 0 ? { coreGaps: builtGaps } : {}),
      ...(deviceFeed ? { deviceFeed: publicFeed(deviceFeed), device } : {}),
    },
    deviceFeed ? { headers: { 'Cache-Control': 'no-store' } } : undefined
  );
}

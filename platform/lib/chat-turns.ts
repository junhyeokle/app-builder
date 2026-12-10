import fs from 'fs';
import os from 'os';
import path from 'path';
import { modelDisplayName } from '@/lib/model-catalog';
import { describeFailure, type FailureKind } from '@/lib/user-errors';

// What the chat route (app/api/projects/[slug]/chat) and the build route
// (app/api/projects/[slug]/build) share: the stored conversation's shape, the
// lock's stage, and how a generator result is read.

// `model` (ai messages only): which generation model produced the result,
// as shown under the message.
//
// `coreGaps` / `gapChoices` (ai messages only): what the app will NOT do, told
// before the build (generator/lib/core-gaps.js), and the answers offered when
// one of them makes it another kind of app. Kept with the message so a reload
// shows the same warning.
export type CoreGap = {
  feature: string;
  whyMissing: string;
  whatYouGetInstead: string;
  productChange: 'different_product' | 'reduced';
  confirmedByUser?: boolean;
};
export type GapChoice = { id: string; label: string; reply: string };
// `gapResolved`: the button id the user pressed on this confirmation (it is
// then closed); a confirmation without it is still open.
//
// `detail` (ai messages only): a failed turn's "자세히" - the last lines of the
// real error (lib/user-errors.ts errorDetail), while the platform is in
// development.
export type ChatMsg = { role: 'user' | 'ai'; text: string; model?: string; coreGaps?: CoreGap[]; gapChoices?: GapChoice[]; gapResolved?: string; detail?: string };

export const GAP_CHOICE_IDS = ['reduced', 'wait', 'change'];

/** Index of the newest ai message whose gap choices are still open, or -1. */
export function openGapIndex(msgs: ChatMsg[]): number {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'ai' && m.gapChoices?.length) return m.gapResolved ? -1 : i;
  }
  return -1;
}

/** Closes the open confirmation, if any, with the button that was pressed. */
export function markGapResolved(msgs: ChatMsg[], used: unknown) {
  if (typeof used !== 'string' || !GAP_CHOICE_IDS.includes(used)) return;
  const i = openGapIndex(msgs);
  if (i >= 0) msgs[i] = { ...msgs[i], gapResolved: used };
}

const GAP_TEXT_MAX = 400;
export const isShortText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= GAP_TEXT_MAX;

/** The generator's coreGaps, checked field by field (it is stored and rendered); null when it is not a list. */
export function coreGapsOf(raw: unknown): CoreGap[] | null {
  if (!Array.isArray(raw)) return null;
  const gaps: CoreGap[] = [];
  for (const g of raw.slice(0, 8) as Record<string, unknown>[]) {
    if (!g || !isShortText(g.feature) || !isShortText(g.whyMissing) || !isShortText(g.whatYouGetInstead)) continue;
    gaps.push({
      feature: g.feature,
      whyMissing: g.whyMissing,
      whatYouGetInstead: g.whatYouGetInstead,
      productChange: g.productChange === 'different_product' ? 'different_product' : 'reduced',
      ...(g.confirmedByUser === true ? { confirmedByUser: true } : {}),
    });
  }
  return gaps;
}

// One chat turn at a time per project: a non-null progress_stage is the lock
// (see the chat route). Written as the lock. One of the UI's conversational
// stages (CONVERSATIONAL_STAGES in project-workspace.tsx), so taking the lock
// does not look like code generation has started.
export const LOCK_STAGE = '생각하고 있어요...';

// progress_stage values a run writes before any building starts: the lock
// itself, and freeform-analyze.js's discovery and design-sheet stages
// (generator/freeform-analyze.js, analyze.js). Any other stage left on the
// row when a run ends means freeform.js / generate.js got as far as building
// - the expensive part - so it counts as a generation even if it then failed
// or was cancelled. Must follow those scripts' setProgress calls.
export const PRE_BUILD_STAGES = new Set([LOCK_STAGE, '대화를 이어가고 있어요...', '지금까지 얘기한 내용을 정리하고 있어요...', '설계서를 정리하고 있어요...']);

export type UsageEntry = { model?: unknown; requestedModel?: unknown; role?: unknown };

// The generator reports every model call in `llmUsage` (RESULT_JSON) and in an
// LLM_USAGE_JSON line on exit. Not metered yet - logged, so it is not lost.
export function usageFrom(result: Record<string, unknown> | null, output?: string): UsageEntry[] {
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
export async function servedModelLabel(usage: UsageEntry[]): Promise<string | null> {
  const last = [...usage].reverse().find((e) => e.role === 'generation' && typeof e.model === 'string');
  if (!last) return null;
  const served = await modelDisplayName(last.model as string);
  if (typeof last.requestedModel === 'string' && last.requestedModel !== last.model) {
    return `${served} (${await modelDisplayName(last.requestedModel)} 대신 응답)`;
  }
  return served;
}

/** { turns: string[], omittedTurns } as the generator reports it, or null. */
export function userRequestOf(raw: unknown): { turns: string[]; omittedTurns: number } | null {
  const r = raw as { turns?: unknown; omittedTurns?: unknown } | null | undefined;
  if (!r || typeof r !== 'object' || !Array.isArray(r.turns) || r.turns.length === 0) return null;
  if (!r.turns.every((t) => typeof t === 'string')) return null;
  const omitted = typeof r.omittedTurns === 'number' && Number.isInteger(r.omittedTurns) && r.omittedTurns >= 0 ? r.omittedTurns : 0;
  return { turns: r.turns as string[], omittedTurns: omitted };
}

/**
 * Runs `fn` with the sheet in a private temporary file (the generator reads
 * it with --sheet-file; argv would show the creator's content to every
 * process on the host), removed afterwards however `fn` ends.
 */
export async function withSheetFile<T>(sheet: unknown, fn: (file: string) => Promise<T>): Promise<T> {
  return withJsonFile(sheet, fn);
}

/** Like withSheetFile, for any JSON value handed to a generator by file. */
export async function withJsonFile<T>(value: unknown, fn: (file: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-builder-sheet-'));
  try {
    const file = path.join(dir, 'data.json');
    fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
    return await fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The recent conversation a post-build turn hands the generator
 * (--history-file, generator/lib/chat-history.js), so that "다시 해줘" or
 * "아직도 그대론데?" can be read against what came before.
 */
export function recentHistory(msgs: ChatMsg[], max = 8): { role: 'user' | 'ai'; text: string }[] {
  return msgs.slice(-max).map((m) => ({ role: m.role, text: m.text.slice(0, 1200) }));
}

/**
 * The ai message for a failed turn (lib/user-errors.ts describeFailure): the
 * stage, what happened, whether anything changed - and its "자세히" detail.
 * A modification always rolls back on failure
 * (generator/lib/modification-guard.js), so kind 'modify' says the app is
 * unchanged.
 */
export function failureMessage(raw: unknown, kind: FailureKind): ChatMsg & { role: 'ai' } {
  const { message, detail } = describeFailure(raw, kind);
  return detail ? { role: 'ai', text: message, detail } : { role: 'ai', text: message };
}

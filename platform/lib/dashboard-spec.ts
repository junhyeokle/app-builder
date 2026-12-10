import 'server-only';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { dashboardPropose } from '@/lib/app-data';

// The per-app dashboard spec, platform side. The spec itself (what sections
// THIS app's dashboard shows; generator/lib/dashboard-spec.js documents and
// validates it) is kept in platform_projects.spec.dashboard, next to
// spec.sheet, server-only like the rest of spec:
//   spec.dashboard = { version, source: 'ai' | 'fallback', sections, forVersion, madeAt, layout? }
//     forVersion  the preview_version it was proposed for; a newer build
//                 proposes again on the next dashboard open (so apps built
//                 before this feature get one too)
//     layout      the creator's own arrangement: { order: id[], hidden: id[] }
// Writes merge into the stored spec and are conditional on no chat turn
// holding the project and on spec.sheetVersion being what was read, so they
// never overwrite a sheet edit or a build's final write.
//
// The chat, build and sheet routes keep spec.dashboard when they rewrite
// spec, and ask for a new proposal at the end of a successful build (once per
// build, never counted against daily limits). The new proposal gets the
// previous sections so it reuses their ids, which keeps the creator's
// arrangement; sections whose tables or columns are gone are dropped by
// validation (generator/lib/dashboard-spec.js).

export type DashboardLayout = { order: string[]; hidden: string[] };
export type StoredDashboard = {
  version: number;
  source: 'ai' | 'fallback';
  sections: Record<string, unknown>[];
  /** Plain Korean names of the app's kinds of data, by table key. */
  labels?: Record<string, string>;
  /** Plain Korean names of the app's columns, by table key and column. */
  fields?: Record<string, Record<string, string>>;
  forVersion: number | null;
  madeAt: string;
  layout?: DashboardLayout;
};

const ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;

export function cleanLayout(raw: unknown): DashboardLayout | null {
  const r = raw as { order?: unknown; hidden?: unknown } | null;
  if (!r || typeof r !== 'object') return null;
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && ID_RE.test(x)).slice(0, 40) : []);
  return { order: [...new Set(ids(r.order))], hidden: [...new Set(ids(r.hidden))] };
}

function storedOf(spec: Record<string, unknown> | null): StoredDashboard | null {
  const d = spec?.dashboard as Record<string, unknown> | undefined;
  if (!d || typeof d !== 'object' || !Array.isArray(d.sections) || typeof d.madeAt !== 'string') return null;
  return {
    version: typeof d.version === 'number' ? d.version : 1,
    source: d.source === 'ai' ? 'ai' : 'fallback',
    sections: d.sections as Record<string, unknown>[],
    ...(d.labels && typeof d.labels === 'object' ? { labels: d.labels as Record<string, string> } : {}),
    ...(d.fields && typeof d.fields === 'object' ? { fields: d.fields as Record<string, Record<string, string>> } : {}),
    forVersion: typeof d.forVersion === 'number' ? d.forVersion : null,
    madeAt: d.madeAt,
    ...(cleanLayout(d.layout) ? { layout: cleanLayout(d.layout)! } : {}),
  };
}

type Row = { spec: Record<string, unknown> | null; preview_version: number | null; progress_stage: string | null; generation_model?: string | null };

async function readRow(writer: SupabaseClient, userId: string, slug: string): Promise<Row | null> {
  const { data, error } = await writer
    .from('platform_projects')
    .select('spec, preview_version, progress_stage')
    .eq('slug', slug)
    .eq('user_id', userId)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as Row;
  // The model the creator builds with (absent on databases without the column).
  const { data: m } = await writer.from('platform_projects').select('generation_model').eq('slug', slug).eq('user_id', userId).maybeSingle();
  row.generation_model = typeof m?.generation_model === 'string' ? m.generation_model : null;
  return row;
}

/**
 * Merge `dashboard` into the stored spec, unless a turn holds the project or
 * the sheet moved on since `row` was read. The spec is read again right
 * before the write and only `dashboard` is changed in it, so a device feed
 * saved meanwhile (saveDeviceFeed in lib/device-link.ts, which leaves
 * updated_at alone) is kept; the write is refused if the feed changes between
 * that read and the write.
 */
async function writeDashboard(writer: SupabaseClient, userId: string, slug: string, row: Row, dashboard: StoredDashboard): Promise<boolean> {
  const { data: fresh, error: readError } = await writer.from('platform_projects').select('spec').eq('slug', slug).eq('user_id', userId).maybeSingle();
  if (readError || !fresh) return false;
  const current = fresh.spec && typeof fresh.spec === 'object' ? (fresh.spec as Record<string, unknown>) : {};
  const spec = { ...current, dashboard };
  let q = writer.from('platform_projects').update({ spec }).eq('slug', slug).eq('user_id', userId).is('progress_stage', null);
  const sv = row.spec?.sheetVersion;
  q = typeof sv === 'number' ? q.eq('spec->>sheetVersion', String(sv)) : q.is('spec->>sheetVersion', null);
  const feed = current.deviceFeed;
  q = feed === undefined || feed === null ? q.is('spec->deviceFeed', null) : q.eq('spec->deviceFeed', JSON.stringify(feed));
  const { data, error } = await q.select('slug');
  if (error) console.error(`[platform] dashboard spec of ${slug} not saved: ${error.code ?? 'error'}`);
  return !error && Array.isArray(data) && data.length === 1;
}

// Builds already proposed with the model in this process: a proposal whose
// save was refused is not paid for again on every open (fallback instead).
const proposedFor = new Map<string, number | null>();

const inFlight = new Map<string, Promise<{ ok: true; dashboard: StoredDashboard | null } | { ok: false; code: string }>>();

/**
 * The dashboard spec for the app's current build: the stored one when it was
 * made for this preview_version, otherwise a new proposal (one Claude call
 * through generator/scripts/dashboard-propose.js, or the schema fallback),
 * stored with the creator's layout kept. `dashboard: null` means the app has
 * nothing to show (no data kinds). Concurrent calls for one app share a run.
 */
export function ensureDashboardSpec(writer: SupabaseClient, userId: string, slug: string) {
  const running = inFlight.get(slug);
  if (running) return running;
  const run = (async () => {
    const row = await readRow(writer, userId, slug);
    if (!row) return { ok: false as const, code: 'project_missing' };
    const stored = storedOf(row.spec);
    const version = typeof row.preview_version === 'number' ? row.preview_version : null;
    // A spec from before names were kept (no `labels`, or no Korean column names `fields`) is proposed once more.
    if (stored && stored.forVersion === version && stored.labels && stored.fields) return { ok: true as const, dashboard: stored };

    const sheet = row.spec?.sheet;
    const context = {
      // The arrangement the creator made keeps working when the new proposal reuses its ids.
      ...(stored ? { previous: stored.sections.map((x) => ({ id: x.id, type: x.type, title: x.title, table: x.table })), labels: stored.labels ?? {}, fields: stored.fields ?? {} } : {}),
      appName: typeof row.spec?.appName === 'string' ? row.spec.appName : undefined,
      description: typeof row.spec?.description === 'string' ? row.spec.description : undefined,
      ...(sheet && typeof sheet === 'object' ? { sheet } : {}),
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-'));
    const file = path.join(dir, 'context.json');
    let res;
    try {
      fs.writeFileSync(file, JSON.stringify(context), { mode: 0o600 });
      // Only a Claude model the project already builds with; the script falls back to the platform's Claude default.
      const model = row.generation_model && row.generation_model.startsWith('claude-') ? [`--model=${row.generation_model}`] : [];
      const once = proposedFor.has(slug) && proposedFor.get(slug) === version ? ['--fallback-only'] : [];
      res = await dashboardPropose([slug, ...model, ...once, `--context-file=${file}`]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (!res.ok) return { ok: false as const, code: res.code };
    const spec = res.data.spec as { version?: number; source?: string; labels?: Record<string, string>; fields?: Record<string, Record<string, string>>; sections?: Record<string, unknown>[] } | null;
    if (!spec || !Array.isArray(spec.sections)) return { ok: true as const, dashboard: null };
    const dashboard: StoredDashboard = {
      version: spec.version ?? 1,
      source: spec.source === 'ai' ? 'ai' : 'fallback',
      sections: spec.sections,
      ...(spec.labels ? { labels: spec.labels } : {}),
      ...(spec.fields ? { fields: spec.fields } : {}),
      forVersion: version,
      madeAt: new Date().toISOString(),
      ...(stored?.layout ? { layout: stored.layout } : {}),
    };
    // Not saved while a turn runs (its final write replaces spec); shown anyway.
    if (row.progress_stage === null) await writeDashboard(writer, userId, slug, row, dashboard);
    // Only a proposal the model made is recorded: a failed one (the fallback) is tried again on the next open.
    if (dashboard.source === 'ai') {
      proposedFor.set(slug, version);
      if (proposedFor.size > 2000) proposedFor.delete(proposedFor.keys().next().value as string);
    }
    return { ok: true as const, dashboard };
  })().finally(() => inFlight.delete(slug));
  inFlight.set(slug, run);
  return run;
}

/** Save the creator's arrangement; false when nothing was stored to arrange or the write was refused. */
export async function saveDashboardLayout(writer: SupabaseClient, userId: string, slug: string, layout: DashboardLayout): Promise<boolean> {
  const row = await readRow(writer, userId, slug);
  const stored = row ? storedOf(row.spec) : null;
  if (!row || !stored) return false;
  const known = new Set(stored.sections.map((s) => s.id));
  const clean = { order: layout.order.filter((id) => known.has(id)), hidden: layout.hidden.filter((id) => known.has(id)) };
  return writeDashboard(writer, userId, slug, row, { ...stored, layout: clean });
}

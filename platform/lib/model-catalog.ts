import 'server-only';
import { execFile } from 'child_process';
import path from 'path';

// The generation models a creator may pick, from the ONE catalogue:
// generator/lib/llm/catalog.js. Rather than a copy that could drift, the
// platform runs the generator's own `scripts/print-model-catalog.js` (no
// network) and caches its JSON. That script also reports whether each
// provider's API key is set in generator/.env (booleans only) and which model
// a role uses when none is passed - things the platform cannot see itself,
// because the keys live in the generator's environment.
//
// Cached for CACHE_MS, so a key added to generator/.env shows up without a
// restart; a failed load is not cached.

const GENERATOR_DIR = path.join(process.cwd(), '..', 'generator');
const CACHE_MS = 5 * 60 * 1000;

type CatalogEntry = {
  id: string;
  provider: 'claude' | 'gemini';
  family: string;
  familyLabel?: string;
  version: string;
  sortKey?: number;
  displayName: string;
  roles: string[];
  inputUsdPerMTok?: number | null;
  outputUsdPerMTok: number | null;
  maxOutputTokens?: number | null;
  tier: 'standard' | 'premium';
  status: 'available' | 'hidden';
  selectable: boolean;
};

type CatalogJson = {
  schemaVersion: number;
  defaults: { generation: string; chat: string };
  effectiveDefaults?: { generation: string | null; chat: string | null };
  keys?: { claude: boolean; gemini: boolean };
  models: CatalogEntry[];
};

/** One model as the picker sees it (GET /api/models). */
export type PickerModel = {
  id: string;
  provider: 'claude' | 'gemini';
  family: string;
  familyLabel: string;
  version: string;
  /** For ordering inside a family: higher is newer. */
  sortKey: number;
  displayName: string;
  tier: 'standard' | 'premium';
  selectable: boolean;
  available: boolean;
  unavailableReason: string | null;
  /** USD per 1M tokens from the catalogue; null when not known (Gemini today). */
  inputUsdPerMTok: number | null;
  outputUsdPerMTok: number | null;
  maxOutputTokens: number | null;
};

export type ModelCatalog = {
  /** The generation model used when the request names none (see PLATFORM_DEFAULT_MODEL_ID). */
  defaultModelId: string | null;
  models: PickerModel[];
};

/**
 * The platform's default generation model: used when the creator has not
 * picked one, as long as it is available (its provider key is configured).
 * Otherwise the generator's own effective default applies, unchanged. This
 * is the one place the platform default lives: toPicker() reports it to the
 * picker and resolveDefaultModel() hands it to the chat route.
 */
export const PLATFORM_DEFAULT_MODEL_ID = 'claude-sonnet-5-5';

export const PREMIUM_REASON = '상위 요금제 전용';
export const NOT_READY_REASON = '준비 중';

// The script name arrives as a parameter and the path is resolved by cwd:
// Turbopack folds literal script paths in child_process calls into module
// resolution and fails the build (see app/api/projects/[slug]/apk/route.ts).
function runGeneratorScript(scriptName: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('node', [scriptName], { cwd: GENERATOR_DIR, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout)
    );
  });
}

function finiteOrNull(n: unknown): number | null {
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function versionKey(version: string): number {
  const [major, minor = '0'] = version.split('.');
  return Number(major) * 100 + Number(minor);
}

/**
 * The picker's view of the catalogue: generation-capable models only.
 * Hidden models are left out - except premium ones, which are shown locked
 * ("상위 요금제 전용"; there is no plan system yet, so they can never be
 * chosen). A model whose provider key is not configured on the server is
 * shown but unavailable ("준비 중").
 */
export function toPicker(json: CatalogJson): ModelCatalog {
  const keys = json.keys ?? { claude: false, gemini: false };
  const models = json.models
    .filter((m) => m.roles.includes('generation'))
    .filter((m) => m.status === 'available' || m.tier === 'premium')
    .map((m): PickerModel => {
      const premium = m.tier === 'premium';
      const keyMissing = !keys[m.provider];
      const available = m.selectable && !premium && !keyMissing;
      return {
        id: m.id,
        provider: m.provider,
        family: m.family,
        familyLabel: m.familyLabel ?? m.family,
        version: m.version,
        sortKey: m.sortKey ?? versionKey(m.version),
        displayName: m.displayName,
        tier: m.tier,
        selectable: m.selectable,
        available,
        unavailableReason: available ? null : premium ? PREMIUM_REASON : NOT_READY_REASON,
        inputUsdPerMTok: finiteOrNull(m.inputUsdPerMTok),
        outputUsdPerMTok: finiteOrNull(m.outputUsdPerMTok),
        maxOutputTokens: finiteOrNull(m.maxOutputTokens),
      };
    });
  const usable = (id: string | null | undefined) => !!id && models.some((m) => m.id === id && m.available);
  const effective = json.effectiveDefaults?.generation ?? json.defaults.generation;
  const defaultModelId = usable(PLATFORM_DEFAULT_MODEL_ID) ? PLATFORM_DEFAULT_MODEL_ID : usable(effective) ? effective : null;
  return { defaultModelId, models };
}

let cached: { at: number; catalog: ModelCatalog } | null = null;
let loading: Promise<ModelCatalog> | null = null;

/** The picker catalogue (cached). Throws if the generator's script cannot be run. */
export async function getModelCatalog(): Promise<ModelCatalog> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.catalog;
  if (!loading) {
    loading = runGeneratorScript('scripts/print-model-catalog.js')
      .then((stdout) => {
        const catalog = toPicker(JSON.parse(stdout) as CatalogJson);
        cached = { at: Date.now(), catalog };
        return catalog;
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

export type ModelCheck = { ok: true; model: PickerModel } | { ok: false; status: 400 | 503; message: string };

/**
 * Validate a model id sent with a chat request: it must be in the picker's
 * catalogue, serve generation, and be available now.
 */
export async function checkRequestedModel(id: unknown): Promise<ModelCheck> {
  if (typeof id !== 'string' || !id || id.length > 100) {
    return { ok: false, status: 400, message: '선택한 모델을 찾을 수 없어요. 모델을 다시 골라주세요.' };
  }
  let catalog: ModelCatalog;
  try {
    catalog = await getModelCatalog();
  } catch (err) {
    console.error('[platform] model catalogue could not be loaded:', (err as Error).message);
    return { ok: false, status: 503, message: '모델 목록을 불러오지 못했어요. 잠시 후 다시 시도해주세요.' };
  }
  const model = catalog.models.find((m) => m.id === id);
  if (!model) return { ok: false, status: 400, message: '선택한 모델을 찾을 수 없어요. 모델을 다시 골라주세요.' };
  if (model.tier === 'premium') {
    return { ok: false, status: 400, message: `${model.displayName}은(는) 상위 요금제에서만 쓸 수 있어요. 다른 모델을 골라주세요.` };
  }
  if (!model.available) {
    return { ok: false, status: 400, message: `${model.displayName}은(는) 아직 준비 중이에요. 다른 모델을 골라주세요.` };
  }
  return { ok: true, model };
}

/**
 * The model to pass to the generator when the request names none: the
 * platform default if it is available, else null (the generator's own
 * default, as before). A catalogue that cannot be loaded also gives null.
 */
export async function resolveDefaultModel(): Promise<string | null> {
  try {
    const catalog = await getModelCatalog();
    return catalog.defaultModelId === PLATFORM_DEFAULT_MODEL_ID ? PLATFORM_DEFAULT_MODEL_ID : null;
  } catch (err) {
    console.error('[platform] model catalogue could not be loaded:', (err as Error).message);
    return null;
  }
}

/** Display name for a model id from the cached catalogue, or the id itself. */
export async function modelDisplayName(id: string): Promise<string> {
  try {
    const catalog = await getModelCatalog();
    return catalog.models.find((m) => m.id === id)?.displayName ?? id;
  } catch {
    return id;
  }
}

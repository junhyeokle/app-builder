import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { ACCOUNT_DELETING_MESSAGE, isAccountDeleting } from '@/lib/account-marker';
import { isValidSlug } from '@/lib/generated-projects';
import { readProjectSpec } from '@/lib/device-link';
import { chatLockFreeFilter } from '@/lib/generator-runs';
import { validateSheet } from '@/lib/design-sheet';
import { loadMoods } from '@/lib/sheet-moods';

// Saves the creator's edits to the design sheet (설계서). Owner-only; checked
// with the same rules the generator uses (lib/design-sheet.ts). Only while
// the sheet is the thing being worked on (planned, or a build from it
// failed) and no turn or build holds the project's lock - that run writes the
// sheet itself when it ends.
//
// `baseVersion`: the sheetVersion the edit was made on. The write is
// conditional on it, so an edit made on an older sheet (another tab, a chat
// turn that changed it meanwhile) is refused instead of overwriting.
//
// What the creator cannot change here: what the app will not do (`limits`,
// from the conversation's confirmations - consent is given only by the chat's
// buttons) and the questions the AI answered, both kept from the stored sheet.

const EDITABLE_STATUSES = ['planned', 'failed'];

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isValidSlug(slug)) return NextResponse.json({ error: '잘못된 프로젝트 주소예요.' }, { status: 400 });
  const body = await request.json().catch(() => null);
  const baseVersion = body?.baseVersion;
  if (!Number.isInteger(baseVersion) || baseVersion < 1) return NextResponse.json({ error: '설계서를 저장하지 못했어요. 페이지를 새로고침해 주세요.' }, { status: 400 });

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: '로그인이 필요해요.' }, { status: 401 });
  const userId = userData.user.id;
  if (isAccountDeleting(userId)) return NextResponse.json({ error: ACCOUNT_DELETING_MESSAGE }, { status: 409 });

  // Ownership: RLS-scoped read with the user's own session.
  const { data: current } = await supabase.from('platform_projects').select('status').eq('slug', slug).maybeSingle();
  if (!current) return NextResponse.json({ error: '프로젝트를 찾지 못했어요.' }, { status: 404 });
  const writer = projectWriter(supabase);
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 });
  if (!EDITABLE_STATUSES.includes(current.status)) {
    return NextResponse.json({ error: '지금은 설계서를 고칠 수 없어요. 만든 앱은 대화로 고쳐 주세요.' }, { status: 409 });
  }

  const spec = (await readProjectSpec(writer, userId, slug)).spec;
  const moods = loadMoods();
  const stored = validateSheet(spec?.sheet, { moods }).sheet;
  if (!spec || !stored) return NextResponse.json({ error: '설계서를 찾지 못했어요. 페이지를 새로고침해 주세요.' }, { status: 409 });

  const edited = body?.sheet && typeof body.sheet === 'object' ? (body.sheet as Record<string, unknown>) : null;
  // "바뀜" marks: the client clears the one it edited; it can only drop marks, never add one.
  const changed = Array.isArray(edited?.changed) ? edited.changed.filter((c) => typeof c === 'string' && stored.changed.includes(c)) : [];
  const { sheet, errors } = validateSheet(edited ? { ...edited, limits: stored.limits, answered: stored.answered, changed } : null, { moods });
  if (!sheet) {
    console.info(`[platform] sheet save refused for ${slug}: ${errors.join('; ')}`);
    return NextResponse.json({ error: '설계서에 비어 있는 곳이 있어요. 앱 이름, 기능 하나, 화면 하나는 꼭 있어야 해요.' }, { status: 400 });
  }

  const sheetVersion = baseVersion + 1;
  const { data: saved, error } = await writer
    .from('platform_projects')
    // A renamed app renames the project too; otherwise the project keeps the
    // name it has (the creator may have named it themselves).
    .update({
      spec: { ...spec, appName: sheet.appName, sheet, sheetVersion },
      ...(sheet.appName !== stored.appName ? { app_name: sheet.appName } : {}),
    })
    .eq('slug', slug)
    .eq('user_id', userId)
    .in('status', EDITABLE_STATUSES)
    .eq('spec->>sheetVersion', String(baseVersion))
    .or(chatLockFreeFilter(slug))
    .select('slug');
  if (error) {
    console.error(`sheet save for ${slug} failed:`, error.message);
    return NextResponse.json({ error: '설계서를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 });
  }
  if (!saved || saved.length !== 1) {
    return NextResponse.json(
      { error: '설계서가 그사이 바뀌었거나 AI가 작업 중이에요. 잠시 뒤 페이지를 새로고침해 주세요.' },
      { status: 409 }
    );
  }
  return NextResponse.json({ sheet, sheetVersion });
}

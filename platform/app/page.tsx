import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createProject } from '@/lib/project-store';

// V0.3: "/" IS the start screen.
//
// There is no longer a project-selection page in between. Logging in used to
// land on a list of projects with two create buttons, which asked a
// non-developer to make a decision ("템플릿? 프리폼?") before they had said
// anything about what they wanted. The sidebar already lists every project,
// so the list page was redundant as navigation too.
//
// A blank project is REUSED rather than created on every visit. "/" needs a
// real project row for the workspace to render against, but creating one each
// time someone lands here would leave a trail of empty "새 프로젝트" rows. A
// project with no messages has had nothing invested in it, so it is
// indistinguishable from a fresh one - handing the existing one back is the
// same experience with none of the litter.
//
// Two concurrent requests from the same user could both miss the lookup and
// insert; the result is one spare empty project visible in the sidebar, which
// the next visit reuses and which can be deleted. Not worth a lock.
export default async function Home() {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) redirect('/login');

  // RLS scopes this to the caller, so it can only ever reuse their own.
  //
  // "No messages" is decided here rather than as a .eq('messages', '[]')
  // filter: messages is jsonb, and whether an empty-array literal in a
  // PostgREST filter compares the way it reads is not something to find out
  // in production. A project still at 'chatting' has at most a short
  // transcript, so fetching and checking is cheap and unambiguous.
  // mode and app_name are part of "blank" too, not just the transcript:
  // there are pre-V0.3 rows with no messages that are nonetheless template
  // projects and/or carry a name typed into the old creation prompt. Reusing
  // one of those would quietly put a new app on the template pipeline, or
  // open the start screen already titled something the user typed days ago.
  const { data: candidates } = await supabase
    .from('platform_projects')
    .select('slug, messages, mode, app_name')
    .eq('status', 'chatting')
    .eq('mode', 'freeform')
    .is('app_name', null)
    .order('created_at', { ascending: false })
    .limit(50);

  const blank = candidates?.find((p) => !Array.isArray(p.messages) || p.messages.length === 0);
  if (blank) redirect(`/projects/${blank.slug}`);

  // Freeform is the only path new projects take now (the template pipeline is
  // locked to a list/detail/create shape, which "어떤 앱이든" cannot be).
  // Slug generated server-side and written with the project writer
  // (lib/project-store.ts); also where the per-user project cap applies.
  const result = await createProject<{ slug: string }>(supabase, userData.user.id, {
    mode: 'freeform',
    columns: 'slug',
  });
  if (result.ok) redirect(`/projects/${result.project.slug}`);

  // Any failure - at the project cap, a server or configuration problem -
  // renders the reason and the way out (an existing project, whose sidebar
  // can delete others) instead of throwing into an error page.
  const { data: latest } = await supabase
    .from('platform_projects')
    .select('slug')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (
    <div className="flex min-h-screen items-center justify-center px-4" style={{ background: 'var(--background)' }}>
      <div
        className="w-full max-w-sm space-y-4 rounded-2xl border p-8 shadow-xl"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2">
          <div className="brand-mark">A</div>
          <h1 className="text-lg font-semibold">새 프로젝트를 만들 수 없어요</h1>
        </div>
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
          {result.message}
        </p>
        {latest && (
          <Link
            href={`/projects/${latest.slug}`}
            className="block w-full rounded-lg py-2.5 text-center text-sm font-medium transition hover:opacity-90"
            style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
          >
            내 프로젝트로 가기
          </Link>
        )}
      </div>
    </div>
  );
}

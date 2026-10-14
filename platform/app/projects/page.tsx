import { createClient } from '@/lib/supabase/server';
import { NewProjectButton } from './new-project-button';
import { ProjectList } from './project-list';
import { LogoutButton } from './logout-button';

export default async function ProjectsPage() {
  const supabase = await createClient();
  const { data: projects } = await supabase
    .from('platform_projects')
    .select('*')
    .order('created_at', { ascending: false });

  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-10">
      <div className="mb-8 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div
            className="flex h-8 w-8 items-center justify-center rounded-lg text-sm font-bold text-white"
            style={{ background: 'linear-gradient(135deg, var(--primary), var(--primary-hover))' }}
          >
            ✦
          </div>
          <h1 className="text-lg font-semibold">내 프로젝트</h1>
        </div>
        <div className="flex items-center gap-3">
          <NewProjectButton />
          <LogoutButton />
        </div>
      </div>

      <ProjectList initialProjects={projects ?? []} />
    </div>
  );
}

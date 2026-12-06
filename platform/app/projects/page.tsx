import { redirect } from 'next/navigation';

// The project-selection page was removed in V0.3 - "/" is the start screen
// and the workspace sidebar is the project switcher. This stays only so that
// a bookmark or an older link does not 404.
export default function ProjectsIndex() {
  redirect('/');
}

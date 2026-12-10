import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { createClient } from '@/lib/supabase/server';
import { resolveProjectDir } from '@/lib/generated-projects';
import {
  addTokenToBaseUrl,
  expiredPreviewPage,
  getPreviewConfig,
  previewSecurityHeaders,
  previewSlugForHost,
  verifyPreviewToken,
  warnIfPreviewSharesOrigin,
} from '@/lib/preview-origin';
import { isAppPaused, pausedPreviewPage } from '@/lib/app-dashboard-state';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

// Text files that can contain the export's absolute base URL.
const REWRITTEN_EXTENSIONS = new Set(['.html', '.js', '.css', '.json']);

function errorResponse(message: string, status: number, headers: Record<string, string>) {
  return NextResponse.json({ error: message }, { status, headers });
}

// Serves the static `dist/` output that generate.js already produces as
// part of its build-validation step (see MILESTONES.md M5 5-3: "approach B" -
// show the already-built snapshot instead of running a live dev server).
//
// Two modes, see lib/preview-origin.ts:
// - PREVIEW_ORIGIN set: served only on a preview host (the fixed one, or the
//   one bound to this slug), at /preview/<slug>/<token>/<file>, authorised by
//   the signed token alone (the platform session cookie does not exist
//   there). Refused on any other host.
// - not set: served on the platform host at /preview/<slug>/<file>,
//   authorised by the owner's session (dev, or explicitly allowed; logs a
//   warning).
export async function GET(request: Request, { params }: { params: Promise<{ slug: string; path?: string[] }> }) {
  const { slug, path: subPathRaw } = await params;
  const config = getPreviewConfig();
  warnIfPreviewSharesOrigin(config);

  let headers = previewSecurityHeaders("'self'");
  if (config.mode === 'misconfigured') return errorResponse('Preview is not available', 503, headers);

  // The sub-path was already checked for containment below, but `slug` itself
  // was interpolated unchecked - so "../../something" picked any directory on
  // disk that happened to contain a dist/ folder and served files out of it.
  const projectDir = resolveProjectDir(slug);
  if (!projectDir) return errorResponse('Invalid project slug', 400, headers);

  let subPath = subPathRaw ?? [];
  let token: string | null = null;
  let expired = false;

  if (config.mode === 'separate') {
    // The proxy already refuses this on non-preview hosts, but its matcher
    // skips image-extension paths, so the route enforces it too. A per-slug
    // preview host serves only its own project.
    const hostSlug = previewSlugForHost(config, request.headers.get('host'));
    if (hostSlug === null || (hostSlug !== '*' && hostSlug !== slug)) {
      return errorResponse('Not found', 404, headers);
    }
    headers = previewSecurityHeaders(config.platformOrigin);
    token = subPath[0] ?? null;
    const verdict = token ? verifyPreviewToken(config.secret, token, slug) : 'invalid';
    if (verdict === 'invalid') return errorResponse('Invalid preview link', 401, headers);
    expired = verdict === 'expired';
    subPath = subPath.slice(1);
  } else {
    // This route must check ownership itself. The proxy matcher exempts
    // any path ending in an image extension (.png, .svg, ...), so for those
    // requests no session handling runs at all - and nothing else here ever
    // asked who was requesting, so any signed-in user (and, for image paths,
    // anyone) could read another user's generated app. The row lookup is
    // scoped to the caller by RLS: someone else's slug returns no row.
    const supabase = await createClient();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return errorResponse('Not signed in', 401, headers);
    const { data: project } = await supabase.from('platform_projects').select('slug').eq('slug', slug).maybeSingle();
    if (!project) return errorResponse('Project not found', 404, headers);
  }

  // Paused from the dashboard (lib/app-dashboard-state.ts): a page load gets
  // the "paused" page, anything else is refused, until the owner resumes.
  if (isAppPaused(slug)) {
    const ext = path.extname(subPath[subPath.length - 1] ?? '');
    if (!ext || ext === '.html') {
      return new NextResponse(pausedPreviewPage(), { status: 503, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
    }
    return errorResponse('App is paused', 503, headers);
  }

  const distDir = path.join(projectDir, 'dist');

  if (!fs.existsSync(distDir)) {
    return errorResponse('No preview build found for this project yet', 404, headers);
  }

  const relPath = subPath.length > 0 ? subPath.join('/') : 'index.html';
  let filePath = path.resolve(distDir, relPath);

  // Compare against distDir + separator: a bare startsWith(distDir) would
  // also accept a sibling directory whose name merely begins with it.
  if (filePath !== distDir && !filePath.startsWith(distDir + path.sep)) {
    return errorResponse('Invalid path', 400, headers);
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // Expo Router's static export is a single-page app; unknown sub-paths
    // fall back to index.html so client-side routing can take over.
    filePath = path.join(distDir, 'index.html');
  }

  const ext = path.extname(filePath);

  if (expired) {
    // A page load with an expired link (the app reloaded itself, or the
    // workspace was left open): tell the workspace to fetch a fresh link.
    // Assets with an expired link are simply refused.
    if (ext === '.html' && config.mode === 'separate') {
      return new NextResponse(expiredPreviewPage(config.platformOrigin), {
        status: 401,
        headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    return errorResponse('Preview link expired', 401, headers);
  }

  const contentType = CONTENT_TYPES[ext] || 'application/octet-stream';
  let body: Buffer | string = fs.readFileSync(filePath);
  if (token && REWRITTEN_EXTENSIONS.has(ext)) {
    body = addTokenToBaseUrl(body.toString('utf8'), slug, token);
  }
  return new NextResponse(body as BodyInit, { headers: { ...headers, 'Content-Type': contentType } });
}

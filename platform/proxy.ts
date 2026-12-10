import { NextResponse, type NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/middleware';
import { getPreviewConfig, isPreviewHost } from '@/lib/preview-origin';

// Next 16 renamed the `middleware` file convention to `proxy` (same behaviour;
// runs on the Node.js runtime).
//
// With PREVIEW_ORIGIN set the hosts are kept apart: a preview host (the fixed
// one, or any host matching the {slug} pattern) serves /preview/* only, with
// no session handling - no platform cookie exists there - and the platform
// host does not serve /preview/* at all. The preview route re-checks both,
// because the matcher below skips image-extension paths.
export async function proxy(request: NextRequest) {
  const config = getPreviewConfig();
  if (config.mode === 'separate') {
    const isPreviewPath = request.nextUrl.pathname.startsWith('/preview/');
    if (isPreviewHost(config, request.headers.get('host'))) {
      return isPreviewPath ? NextResponse.next() : new NextResponse('Not found', { status: 404 });
    }
    if (isPreviewPath) return new NextResponse('Not found', { status: 404 });
  }
  // The relay is called by end users of generated apps, who have no platform
  // session (lib/relay.ts checks their own token); exactly this path.
  if (request.nextUrl.pathname.startsWith('/api/relay/v1/')) return NextResponse.next();
  return updateSession(request);
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};

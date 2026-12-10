import type { NextRequest } from 'next/server';
import { relayOptions, relayPost } from '@/lib/relay';

// The relay on the laptop: POST /api/relay/v1/auth/{signup,signin,signout,device,id}, /v1/session/refresh, /v1/owner/claim
// (lib/relay.ts -> generator/scripts/relay-admin.js -> relay/core.js). No platform session: end users of generated apps call it.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function OPTIONS(request: NextRequest) {
  return relayOptions(request);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  return relayPost(request, `/v1/${path.join('/')}`);
}

import { NextResponse } from 'next/server';
import {
  checkTestPayload,
  deviceAdmin,
  deviceErrorMessage,
  forgetDeviceStatus,
  issueDevice,
  rotateDeviceKey,
  saveDeviceFeed,
  type IssueOutcome,
} from '@/lib/device-link';
import { deviceRouteContext } from '@/lib/device-route';

// POST /api/projects/[slug]/device/<action> - the device panel's actions:
//   provision    register the app's device (when the build could not)
//   rotate-key   new device key; the old one stops at once     body {confirm: true}
//   rotate-code  new connection code (24 h)                     body {disconnectAll?: true, confirm?: true}
//                disconnectAll also removes every connected phone, in the
//                same transaction (device-admin --clear-viewers)
//   send-test    one value written as the device's latest value  body {payload: {...}}
// The key and the code come back once in this response body (no-store) and
// are kept nowhere on the server.
const ACTIONS = new Set(['provision', 'rotate-key', 'rotate-code', 'send-test']);
const MAX_BODY_BYTES = 8 * 1024;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text().catch(() => null);
  if (text === null || Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return null;
  if (text.trim() === '') return {};
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function issued(outcome: IssueOutcome) {
  if (outcome.kind === 'issued') return json({ ok: true, issued: outcome.secrets });
  const status = outcome.kind === 'unavailable' ? 503 : outcome.kind === 'busy' ? 429 : outcome.kind === 'failed' ? 502 : 409;
  return json({ error: outcome.message, reason: outcome.kind, ...(outcome.reason ? { detail: outcome.reason } : {}) }, status);
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string; action: string }> }) {
  const { slug, action } = await params;
  if (!ACTIONS.has(action)) return json({ error: '알 수 없는 요청이에요.' }, 404);
  const body = await readBody(request);
  if (!body) return json({ error: '요청 내용을 읽지 못했어요.' }, 400);

  const gate = await deviceRouteContext(slug, 'action');
  if (!gate.ok) return gate.response;
  const { ctx } = gate;

  if (action === 'provision') {
    // The build itself provisions; this is for a build that could not (the
    // device tables were not there yet, the cap, an error). Not during a
    // chat turn, whose final write replaces spec.
    if (ctx.progressStage !== null) return json({ error: '앱 작업이 끝난 뒤에 다시 시도해주세요.' }, 409);
    // issueDevice records the outcome in spec.deviceFeed itself.
    return issued(await issueDevice(ctx.writer, ctx.userId, slug, ctx.feed));
  }

  if (action === 'rotate-key') {
    if (body.confirm !== true) return json({ error: '열쇠를 다시 발급하려면 확인이 필요해요.' }, 400);
    const outcome = await rotateDeviceKey(slug, ctx.feed.contract);
    if (outcome.kind === 'issued' && outcome.feedPatch && Object.keys(outcome.feedPatch).length) {
      await saveDeviceFeed(ctx.writer, ctx.userId, slug, outcome.feedPatch, undefined, { background: true });
    }
    return issued(outcome);
  }

  if (action === 'rotate-code') {
    const disconnectAll = body.disconnectAll === true;
    if (body.disconnectAll !== undefined && typeof body.disconnectAll !== 'boolean') return json({ error: '요청 내용이 올바르지 않아요.' }, 400);
    if (disconnectAll && body.confirm !== true) return json({ error: '모든 폰의 연결을 끊으려면 확인이 필요해요.' }, 400);
    const res = await deviceAdmin(['rotate-code', slug, '--code-ttl-hours=24', ...(disconnectAll ? ['--clear-viewers'] : [])]);
    forgetDeviceStatus(slug);
    if (!res.ok) {
      const mapped = deviceErrorMessage(res);
      return json({ error: mapped.message, unavailable: mapped.unavailable ?? false, detail: mapped.reason ?? null }, mapped.status);
    }
    return json({
      ok: true,
      issued: {
        deviceId: typeof res.data.deviceId === 'string' ? res.data.deviceId : '',
        claimCode: typeof res.data.claimCode === 'string' ? res.data.claimCode : undefined,
        claimCodeExpiresAt: typeof res.data.claimCodeExpiresAt === 'string' ? res.data.claimCodeExpiresAt : null,
      },
      viewersRemoved: typeof res.data.viewersRemoved === 'number' ? res.data.viewersRemoved : 0,
    });
  }

  // send-test: written directly as the device's latest value (no key is
  // held by the platform, so the CLI's privileged path is used). Connected
  // phones show it like a real value - the panel confirms that first. Its
  // time is recorded apart from the device's own last push (lastTestAt).
  const problem = checkTestPayload(body.payload, ctx.feed.contract);
  if (problem) return json({ error: problem }, 400);
  const res = await deviceAdmin(['send-test', slug, JSON.stringify(body.payload)]);
  forgetDeviceStatus(slug);
  if (!res.ok) {
    const mapped = deviceErrorMessage(res);
    return json({ error: mapped.message, unavailable: mapped.unavailable ?? false, detail: mapped.reason ?? null }, mapped.status);
  }
  const updatedAt = typeof res.data.updatedAt === 'string' ? res.data.updatedAt : new Date().toISOString();
  await saveDeviceFeed(ctx.writer, ctx.userId, slug, { lastTestAt: updatedAt }, undefined, { background: true });
  return json({ ok: true, updatedAt });
}

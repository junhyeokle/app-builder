import { NextResponse } from 'next/server';
import {
  DEVICE_UNAVAILABLE_MESSAGE,
  deviceErrorMessage,
  deviceStatus,
  feedInfo,
  maxDevicesPerUser,
  publicFeed,
  saveDeviceFeed,
} from '@/lib/device-link';
import { deviceRouteContext } from '@/lib/device-route';

// GET: the device panel's status (lib/device-link.ts). The feed (payload
// contract, push address, rules) plus the app's active device as
// device-admin.js `status` reports it (shared per project for a few seconds,
// lib/device-link.ts deviceStatus). No secret is ever part of this answer:
// the key and the code are only shown once, when issued.
//
// lastSeenAt is the device's own last push (only the push RPC sets it);
// lastTestAt is the panel's last test value, kept apart so a test never
// makes a silent device look alive.
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await deviceRouteContext(slug, 'status');
  if (!gate.ok) return gate.response;
  const { ctx } = gate;

  // The address and rules need no key (device-admin `info`): recorded once,
  // so they show after a reload even when no key was issued in this page.
  let feed = ctx.feed;
  if (!feed.pushUrl) {
    const info = await feedInfo(slug, feed.contract);
    if (info) {
      feed = { ...feed, ...info };
      await saveDeviceFeed(ctx.writer, ctx.userId, slug, info, undefined, { background: true });
    }
  }

  const base = { feed: publicFeed(feed), maxDevices: maxDevicesPerUser(), lastTestAt: feed.lastTestAt ?? null };
  const res = await deviceStatus(slug);
  if (!res.ok) {
    const mapped = deviceErrorMessage(res);
    if (mapped.unavailable) {
      return NextResponse.json({ ...base, available: false, message: DEVICE_UNAVAILABLE_MESSAGE, reason: mapped.reason ?? null, device: null });
    }
    return NextResponse.json({ ...base, error: mapped.message }, { status: mapped.status });
  }
  const list = Array.isArray(res.data.devices) ? (res.data.devices as Record<string, unknown>[]) : [];
  const active = list.find((d) => !d.revokedAt) ?? null;
  const device = active && {
    deviceId: active.deviceId ?? null,
    createdAt: active.createdAt ?? null,
    lastSeenAt: active.lastSeenAt ?? null,
    todayCount: typeof active.todayCount === 'number' ? active.todayCount : 0,
    viewerCount: typeof active.viewerCount === 'number' ? active.viewerCount : 0,
    claimCodeExpiresAt: active.claimCodeExpiresAt ?? null,
    claimCodeActive: active.claimCodeActive === true,
  };
  return NextResponse.json({ ...base, available: true, device });
}

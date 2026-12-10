import 'server-only';
import fs from 'fs';
import path from 'path';
import { appDataAdmin } from '@/lib/app-data';
import { resolveProjectDir } from '@/lib/generated-projects';

// Multi-user (shared-data) apps, for the dashboard: whether this app is one,
// its roles with member counts, and whether its owner seat is taken - all
// read-only, through `app-data-admin.js members` (the registry the shared-data
// migration creates in the apps database). Role names come from the app's own
// data spec (<project>/supabase/data-spec.json, written at build time).
// Anything missing - the migration, the registry row, the file - just means
// "not a multi-user app" here: the dashboard then shows no owner card.

export type SharedRole = { role: string; label: string; max: number | null; count: number };
export type SharedAppInfo = {
  closed: boolean;
  roles: SharedRole[];
  members: { active: number; suspended: number; creatorSeat: boolean } | null;
  hasOwnerRole: boolean;
  ownerClaimed: boolean;
  ownerLabel: string;
};

function roleLabels(slug: string): Map<string, string> {
  const labels = new Map<string, string>();
  const dir = resolveProjectDir(slug);
  if (!dir) return labels;
  try {
    const spec = JSON.parse(fs.readFileSync(path.join(dir, 'supabase', 'data-spec.json'), 'utf8')) as { roles?: unknown };
    for (const r of Array.isArray(spec.roles) ? spec.roles : []) {
      const name = (r as { name?: unknown })?.name;
      const label = (r as { label?: unknown })?.label;
      if (typeof name === 'string' && typeof label === 'string' && label.trim()) labels.set(name, label.replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 20));
    }
  } catch {
    // No data spec file: the roles keep plain names.
  }
  return labels;
}

/** The app's multi-user facts, or null when it is not one (or they cannot be read). */
export async function sharedAppInfo(slug: string): Promise<SharedAppInfo | null> {
  const res = await appDataAdmin(['members', slug]);
  if (!res.ok || res.data.shared !== true) return null;
  const labels = roleLabels(slug);
  const rawRoles = Array.isArray(res.data.roles) ? (res.data.roles as { role: string; max: number | null; count: number }[]) : [];
  const roles = rawRoles.map((r) => ({ ...r, label: labels.get(r.role) ?? (r.role === 'owner' ? '운영자' : r.role) }));
  const members = res.data.members as SharedAppInfo['members'];
  return {
    closed: res.data.closed === true,
    roles,
    members: members ?? null,
    hasOwnerRole: res.data.hasOwnerRole === true,
    ownerClaimed: res.data.ownerClaimed === true,
    ownerLabel: roles.find((r) => r.role === 'owner')?.label ?? '운영자',
  };
}

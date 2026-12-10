import 'server-only';
import fs from 'fs';
import path from 'path';
import { appDataAdmin, appDataAdminLong } from '@/lib/app-data';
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
  login: LoginMethod;
  joinMethod: string;
  /** data changes the creator asked for that wait for "데이터 다시 만들기" */
  pendingDataChanges: number;
};

export type LoginMethod = 'none' | 'simple' | 'email' | 'id';
export const LOGIN_METHODS: LoginMethod[] = ['none', 'simple', 'email', 'id'];

function pendingDataChanges(slug: string): number {
  const dir = resolveProjectDir(slug);
  if (!dir) return 0;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'supabase', 'pending-data-change.json'), 'utf8')) as { requests?: unknown };
    return Array.isArray(raw.requests) ? raw.requests.length : 0;
  } catch {
    return 0;
  }
}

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
    login: LOGIN_METHODS.includes(res.data.login as LoginMethod) ? (res.data.login as LoginMethod) : 'email',
    joinMethod: typeof res.data.joinMethod === 'string' ? res.data.joinMethod : 'anyone',
    pendingDataChanges: pendingDataChanges(slug),
  };
}

// The creator's tools (owner-only routes call these after appDataRouteContext): each changes only this slug's app
// (generator/lib/shared-data/provision.js). -> { ok: true, data } | { ok: false, code }

/** Empties the owner seat: the owner code works again; the former owner stays an ordinary member. */
export const resetOwnerSeat = (slug: string) => appDataAdmin(['reset-owner', slug]);

/** The login method only (no data touched). */
export const setLoginMethod = (slug: string, login: LoginMethod) => appDataAdmin(['set-login', slug, login]);

/** Makes this app's data again from its spec (+ the noted data changes): every saved row, member and role is gone. */
export const remakeSharedData = (slug: string) => appDataAdminLong(['remake-data', slug]);

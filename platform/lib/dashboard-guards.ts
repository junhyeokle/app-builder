// Pure checks for the dashboard (no imports, so scripts/probe-dashboard-guards.mjs
// can load this file directly with Node).

export type DashboardLogEntry = { at: string; text: string };
export type DashboardState = { pausedAt: string | null; log: DashboardLogEntry[] };

const MAX_LOG = 100;

/**
 * The dashboard state file's text, parsed strictly. A file that exists but is
 * not exactly this shape is "corrupt": callers must then fail closed (the
 * preview treats the app as paused) and tell the owner.
 */
export function parseDashboardState(text: string): { ok: true; state: DashboardState } | { ok: false } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const r = raw as Record<string, unknown>;
  if (!(r.pausedAt === null || (typeof r.pausedAt === 'string' && !Number.isNaN(Date.parse(r.pausedAt))))) return { ok: false };
  if (!Array.isArray(r.log)) return { ok: false };
  const log: DashboardLogEntry[] = [];
  for (const e of r.log as unknown[]) {
    const entry = e as Record<string, unknown> | null;
    if (!entry || typeof entry.at !== 'string' || typeof entry.text !== 'string') return { ok: false };
    log.push({ at: entry.at, text: entry.text });
  }
  return { ok: true, state: { pausedAt: r.pausedAt as string | null, log: log.slice(0, MAX_LOG) } };
}

/**
 * Cross-site request check for the dashboard's state-changing routes (on top
 * of SameSite cookies): JSON body only, and the request must come from the
 * platform's own pages - Sec-Fetch-Site "same-origin" when the browser sends
 * it, and an Origin equal to this host (or PLATFORM_ORIGIN). A request with
 * neither header is refused: every browser sends Origin on a POST fetch.
 * Returns a reason (for logs) or null when the request is fine.
 */
export function crossSiteProblem(h: {
  contentType: string | null;
  origin: string | null;
  secFetchSite: string | null;
  host: string | null;
  platformOrigin?: string | null;
}): string | null {
  if (!h.contentType || !/^application\/json\s*(;|$)/i.test(h.contentType)) return 'content-type';
  if (h.secFetchSite !== null && h.secFetchSite !== 'same-origin') return 'sec-fetch-site';
  if (!h.origin) return h.secFetchSite === 'same-origin' ? null : 'origin missing';
  let origin: URL;
  try {
    origin = new URL(h.origin);
  } catch {
    return 'origin';
  }
  if (h.platformOrigin) {
    try {
      if (new URL(h.platformOrigin).origin === origin.origin) return null;
    } catch {
      // fall through to the host check
    }
  }
  if (h.host && origin.host.toLowerCase() === h.host.toLowerCase()) return null;
  return 'origin';
}

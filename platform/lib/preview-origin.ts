import { createHmac, timingSafeEqual } from 'crypto';

// Generated apps are model-written JavaScript. Served from the platform's own
// origin they run with the viewer's platform session: they can read the
// (JS-readable) Supabase auth cookie and call /api/projects* as the owner.
// With PREVIEW_ORIGIN set, previews are served only from that origin instead,
// where no platform cookie exists. That origin must be a different SITE (a
// separate registrable domain, e.g. example-usercontent.com), not just a
// subdomain: a same-site subdomain would still get the platform's
// SameSite=Lax cookies attached to requests it makes to the platform.
//
// PREVIEW_ORIGIN is either one fixed origin, or a pattern with a `{slug}`
// placeholder as its first host label (https://{slug}.example-preview.com),
// which gives every project its own origin - and so its own localStorage,
// where generated apps keep their Supabase session. With one fixed origin all
// previews share that storage.
//
// A cross-site iframe cannot rely on its own cookies either (Safari and
// privacy modes block third-party cookies), so access is carried by a signed
// token in the URL path: /preview/<slug>/<token>/<file>. The exported app has
// its base URL (/preview/<slug>) baked into its HTML and bundle as absolute
// paths, so the preview route rewrites that prefix to include the token in
// every text response; asset URLs and client-side routing then keep it.

// A token only grants reading that one project's built preview. The workspace
// fetches a fresh link shortly before expiry (see project-workspace.tsx).
export const PREVIEW_TOKEN_TTL_SECONDS = 2 * 60 * 60;
const MIN_SECRET_BYTES = 32;
const SLUG_PLACEHOLDER = '{slug}';
// Valid project slugs ([a-z0-9] words joined by single hyphens, <= 40 chars;
// lib/generated-projects.ts) are always valid DNS labels, so a slug is used
// as its host label unchanged - no mapping, no collisions. This re-checks the
// DNS-label rules so a host is never built from anything else.
const DNS_LABEL = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_DNS_LABEL = 63;

type Origin = { protocol: string; hostname: string; port: string; origin: string };

export type PreviewConfig =
  | { mode: 'shared' }
  | {
      mode: 'separate';
      // Fixed origin: hostSuffix is null and `fixed` is the origin.
      // Per-slug origin: host = <slug><hostSuffix>.
      fixed: Origin | null;
      protocol: string;
      hostSuffix: string | null;
      port: string;
      platformOrigin: string;
      secret: string;
    }
  | { mode: 'misconfigured'; reason: string };

function parseOrigin(raw: string, name: string): Origin | string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return `${name} is not a valid URL`;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `${name} must be http(s)`;
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    return `${name} must be an origin only (scheme://host[:port])`;
  }
  return { protocol: url.protocol, hostname: url.hostname.toLowerCase(), port: url.port, origin: url.origin };
}

// At least 32 bytes of key material, written as hex or base64/base64url -
// so a short or low-entropy value like 32 spaces is refused.
export function isValidSecret(secret: string): boolean {
  if (/^[0-9a-fA-F]+$/.test(secret)) return secret.length >= MIN_SECRET_BYTES * 2;
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(secret)) {
    return Buffer.from(secret.replace(/-/g, '+').replace(/_/g, '/'), 'base64').length >= MIN_SECRET_BYTES;
  }
  return false;
}

// Rough "same site" key: the last two labels of a DNS name, or the whole
// host for IPs and single-label names (localhost). Not Public-Suffix-List
// aware, so it can refuse two genuinely different sites under a multi-part
// suffix (a.co.uk / b.co.uk) - a safe failure - but never accepts a preview
// host that shares the platform's registrable domain.
function siteKey(hostname: string): string {
  if (/^[0-9.]+$/.test(hostname) || hostname.includes(':') || !hostname.includes('.')) return hostname;
  return hostname.split('.').slice(-2).join('.');
}

function hostWithPort(hostname: string, port: string) {
  return port ? `${hostname}:${port}` : hostname;
}

export function getPreviewConfig(env: NodeJS.ProcessEnv = process.env): PreviewConfig {
  const raw = env.PREVIEW_ORIGIN?.trim();
  if (!raw) {
    // Same-origin previews give a generated app its owner's session. That is
    // tolerable on a developer's machine, never on a server others can reach.
    if (env.NODE_ENV === 'production' && env.ALLOW_SAME_ORIGIN_PREVIEW !== '1') {
      return {
        mode: 'misconfigured',
        reason: 'PREVIEW_ORIGIN is not set in production (set it, or ALLOW_SAME_ORIGIN_PREVIEW=1 to accept same-origin previews)',
      };
    }
    return { mode: 'shared' };
  }

  const placeholders = raw.split(SLUG_PLACEHOLDER).length - 1;
  let parsed: Origin | string;
  let hostSuffix: string | null = null;
  if (placeholders === 0) {
    parsed = parseOrigin(raw, 'PREVIEW_ORIGIN');
  } else {
    const m = /^(https?:\/\/)\{slug\}(\.[^/:]+)(:\d+)?\/?$/.exec(raw);
    if (placeholders !== 1 || !m) {
      return { mode: 'misconfigured', reason: 'PREVIEW_ORIGIN may contain {slug} only once, as the whole first host label' };
    }
    parsed = parseOrigin(raw.replace(SLUG_PLACEHOLDER, 'slug'), 'PREVIEW_ORIGIN');
    if (typeof parsed !== 'string') hostSuffix = parsed.hostname.slice('slug'.length);
  }
  if (typeof parsed === 'string') return { mode: 'misconfigured', reason: parsed };
  // One fixed origin means every user's previews share its localStorage: a
  // preview link someone else sends you runs on the same origin as your own
  // previews and can read what they stored (generated apps keep their
  // Supabase session there).
  if (hostSuffix === null && env.NODE_ENV === 'production' && env.ALLOW_SHARED_PREVIEW_ORIGIN !== '1') {
    return {
      mode: 'misconfigured',
      reason:
        'PREVIEW_ORIGIN is a single fixed origin in production, so all previews would share one origin and its storage; ' +
        'use a per-project pattern like https://{slug}.example-preview.com (or ALLOW_SHARED_PREVIEW_ORIGIN=1 to accept the shared origin)',
    };
  }

  const platform = parseOrigin(env.PLATFORM_ORIGIN?.trim() ?? '', 'PLATFORM_ORIGIN');
  if (typeof platform === 'string') {
    return { mode: 'misconfigured', reason: `${platform} (PLATFORM_ORIGIN is required when PREVIEW_ORIGIN is set)` };
  }

  const secret = env.PREVIEW_TOKEN_SECRET ?? '';
  if (!isValidSecret(secret)) {
    return {
      mode: 'misconfigured',
      reason: `PREVIEW_TOKEN_SECRET must be at least ${MIN_SECRET_BYTES} random bytes, hex or base64 (openssl rand -hex 32)`,
    };
  }

  const config: PreviewConfig = {
    mode: 'separate',
    fixed: hostSuffix === null ? parsed : null,
    protocol: parsed.protocol,
    hostSuffix,
    port: parsed.port,
    platformOrigin: platform.origin,
    secret,
  };

  // The platform host must never be (or match the pattern of) a preview host,
  // and must not share a site with one.
  const platformHost = hostWithPort(platform.hostname, platform.port);
  if (previewSlugForHost(config, platformHost) !== null) {
    return { mode: 'misconfigured', reason: 'PLATFORM_ORIGIN must not be a preview host' };
  }
  if (siteKey(platform.hostname) === siteKey(hostSuffix === null ? parsed.hostname : `x${hostSuffix}`)) {
    return {
      mode: 'misconfigured',
      reason: 'PREVIEW_ORIGIN must be a different site (registrable domain) from PLATFORM_ORIGIN, not a subdomain of it',
    };
  }
  return config;
}

type SeparateConfig = Extract<PreviewConfig, { mode: 'separate' }>;

// For a request's Host header: null if it is not a preview host; otherwise
// the slug the host is bound to, or '*' for the fixed (shared) origin.
export function previewSlugForHost(config: PreviewConfig, hostHeader: string | null): string | null {
  if (config.mode !== 'separate' || !hostHeader) return null;
  const host = hostHeader.toLowerCase();
  if (config.fixed) return host === hostWithPort(config.fixed.hostname, config.fixed.port) ? '*' : null;
  const tail = hostWithPort(config.hostSuffix ?? '', config.port);
  if (!host.endsWith(tail)) return null;
  const label = host.slice(0, -tail.length);
  return label.length <= MAX_DNS_LABEL && DNS_LABEL.test(label) ? label : null;
}

export function isPreviewHost(config: PreviewConfig, hostHeader: string | null): boolean {
  return previewSlugForHost(config, hostHeader) !== null;
}

// The origin a given project's preview is served from, or null if this slug
// cannot be a host label.
export function previewOriginFor(config: SeparateConfig, slug: string): string | null {
  if (config.fixed) return config.fixed.origin;
  if (slug.length > MAX_DNS_LABEL || !DNS_LABEL.test(slug)) return null;
  return `${config.protocol}//${hostWithPort(`${slug}${config.hostSuffix}`, config.port)}`;
}

let warned = false;
export function warnIfPreviewSharesOrigin(config: PreviewConfig) {
  if (warned) return;
  warned = true;
  if (config.mode === 'shared') {
    console.warn(
      '[preview] PREVIEW_ORIGIN is not set: generated app previews are served from the platform origin, ' +
        "where their scripts can read the owner's session cookie and call the platform API as them. " +
        'Set PREVIEW_ORIGIN, PLATFORM_ORIGIN and PREVIEW_TOKEN_SECRET before exposing this server to other users.'
    );
  } else if (config.mode === 'misconfigured') {
    console.error(`[preview] previews disabled: ${config.reason}`);
  }
}

// Only what verification needs: which project, and until when. No user id -
// the URL ends up in logs and history, and ownership was checked at mint.
type TokenPayload = { s: string; e: number };

function sign(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

export function mintPreviewToken(
  secret: string,
  slug: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): { token: string; expiresAt: number } {
  const payload: TokenPayload = { s: slug, e: nowSeconds + PREVIEW_TOKEN_TTL_SECONDS };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { token: `${body}.${sign(secret, body)}`, expiresAt: payload.e };
}

// 'expired' only for a genuine (correctly signed, right project) token past
// its lifetime, so the route can tell the workspace to fetch a fresh link.
export function verifyPreviewToken(
  secret: string,
  token: string,
  slug: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): 'ok' | 'expired' | 'invalid' {
  const parts = token.split('.');
  if (parts.length !== 2) return 'invalid';
  const [body, mac] = parts;
  const expected = Buffer.from(sign(secret, body));
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return 'invalid';
  let payload: TokenPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return 'invalid';
  }
  if (!payload || payload.s !== slug || typeof payload.e !== 'number') return 'invalid';
  return payload.e > nowSeconds ? 'ok' : 'expired';
}

// Rewrites the export's baked-in base URL `/preview/<slug>` to
// `/preview/<slug>/<token>` wherever it ends a path segment, so the HTML's
// script/link tags, the bundle's asset URLs and Expo Router's baseUrl all
// carry the token. Slugs are [a-z0-9-] and tokens are base64url plus '.', so
// neither needs escaping inside the strings it lands in.
export function addTokenToBaseUrl(text: string, slug: string, token: string): string {
  const base = `/preview/${slug}`;
  const pattern = new RegExp(`${base.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}(?=[/"'\`\\\\?#]|$)`, 'g');
  return text.replace(pattern, `${base}/${token}`);
}

// Message an expired preview page posts to the workspace, which then fetches
// a fresh link. Must match project-workspace.tsx.
export const PREVIEW_EXPIRED_MESSAGE = 'app-builder:preview-expired';

// Served instead of the app when a document request's token has expired
// (e.g. the app reloaded itself after the link's lifetime).
export function expiredPreviewPage(platformOrigin: string): string {
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Preview expired</title></head>' +
    '<body style="font-family:sans-serif;padding:24px;color:#555">Preview link expired. Refreshing...' +
    `<script>try{parent.postMessage(${JSON.stringify(PREVIEW_EXPIRED_MESSAGE)},${JSON.stringify(platformOrigin)})}catch(e){}</script>` +
    '</body></html>'
  );
}

// Headers for every preview response. The CSP is deliberately permissive for
// what a React Native Web export does (inline styles, eval in some libraries,
// images/fetches to arbitrary https APIs): its job here is `frame-ancestors`,
// so only the platform can embed the preview. Referrer-Policy keeps the token
// in the URL out of Referer headers sent to whatever the app talks to.
export function previewSecurityHeaders(frameAncestor: string): Record<string, string> {
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
    "style-src 'self' 'unsafe-inline' https:",
    "img-src 'self' data: blob: https: http:",
    "font-src 'self' data: https:",
    "media-src 'self' data: blob: https:",
    "connect-src 'self' https: http: wss: ws:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestor}`,
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'private, no-store',
  };
}

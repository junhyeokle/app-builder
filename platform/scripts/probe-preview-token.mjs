// Offline check of lib/preview-origin.ts: config parsing, host <-> slug
// binding, token mint/verify, base-URL rewriting and headers. No network, no
// database.
// Run: node scripts/probe-preview-token.mjs [path/to/generated/project/dist]
// (Node >= 23.6 loads the .ts module directly.)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  PREVIEW_EXPIRED_MESSAGE,
  PREVIEW_TOKEN_TTL_SECONDS,
  addTokenToBaseUrl,
  expiredPreviewPage,
  getPreviewConfig,
  isPreviewHost,
  isValidSecret,
  mintPreviewToken,
  previewOriginFor,
  previewSecurityHeaders,
  previewSlugForHost,
  verifyPreviewToken,
} from '../lib/preview-origin.ts';

const secret = randomBytes(32).toString('hex');
let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}
const mode = (env) => getPreviewConfig(env).mode;
const base = { PLATFORM_ORIGIN: 'http://localhost:3000', PREVIEW_TOKEN_SECRET: secret };

// H3: same-origin previews only outside production, or when explicitly allowed.
check('H3: unset in dev -> shared', () => {
  assert.equal(mode({ NODE_ENV: 'development' }), 'shared');
  assert.equal(mode({}), 'shared');
});
check('H3: unset in production -> misconfigured', () => assert.equal(mode({ NODE_ENV: 'production' }), 'misconfigured'));
check('H3: unset in production + ALLOW_SAME_ORIGIN_PREVIEW=1 -> shared', () => {
  assert.equal(mode({ NODE_ENV: 'production', ALLOW_SAME_ORIGIN_PREVIEW: '1' }), 'shared');
  assert.equal(mode({ NODE_ENV: 'production', ALLOW_SAME_ORIGIN_PREVIEW: 'true' }), 'misconfigured');
});

// H1: PLATFORM_ORIGIN is required and is what frame-ancestors uses.
check('H1: PLATFORM_ORIGIN missing/invalid -> misconfigured', () => {
  assert.equal(mode({ PREVIEW_ORIGIN: 'http://127.0.0.1:3000', PREVIEW_TOKEN_SECRET: secret }), 'misconfigured');
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'http://127.0.0.1:3000', PLATFORM_ORIGIN: 'localhost:3000' }), 'misconfigured');
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'http://127.0.0.1:3000', PLATFORM_ORIGIN: 'http://localhost:3000/app' }), 'misconfigured');
});
check('H1: platformOrigin taken from env', () => {
  const c = getPreviewConfig({ ...base, PREVIEW_ORIGIN: 'http://127.0.0.1:3000' });
  assert.equal(c.mode, 'separate');
  assert.equal(c.platformOrigin, 'http://localhost:3000');
});
check('platform host may not be or share a site with the preview origin', () => {
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'http://localhost:3000' }), 'misconfigured');
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'http://localhost:3001' }), 'misconfigured');
  assert.equal(
    mode({ ...base, PLATFORM_ORIGIN: 'https://app.example.com', PREVIEW_ORIGIN: 'https://{slug}.preview.example.com' }),
    'misconfigured'
  );
  assert.equal(
    mode({ ...base, PLATFORM_ORIGIN: 'https://example.com', PREVIEW_ORIGIN: 'https://preview.example.com' }),
    'misconfigured'
  );
  assert.equal(
    mode({ ...base, PLATFORM_ORIGIN: 'https://app.example.com', PREVIEW_ORIGIN: 'https://{slug}.example-preview.com' }),
    'separate'
  );
});
check('PREVIEW_ORIGIN shape', () => {
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'http://127.0.0.1:3000/x' }), 'misconfigured');
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'ftp://127.0.0.1' }), 'misconfigured');
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'http://a{slug}.localhost:3000' }), 'misconfigured');
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'http://{slug}.{slug}.localhost:3000' }), 'misconfigured');
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'http://x.{slug}.localhost:3000' }), 'misconfigured');
});

// L5: secret strength.
check('L5: secret must be >= 32 bytes hex/base64', () => {
  assert.equal(isValidSecret(' '.repeat(40)), false);
  assert.equal(isValidSecret('a'.repeat(31)), false);
  assert.equal(isValidSecret('ab'.repeat(31)), false); // 62 hex chars = 31 bytes
  assert.equal(isValidSecret('ab'.repeat(32)), true);
  assert.equal(isValidSecret(randomBytes(32).toString('base64')), true);
  assert.equal(isValidSecret(randomBytes(32).toString('base64url')), true);
  assert.equal(isValidSecret(randomBytes(24).toString('base64')), false);
  assert.equal(isValidSecret('correct horse battery staple!!!!!!!!'), false);
  assert.equal(mode({ ...base, PREVIEW_ORIGIN: 'http://127.0.0.1:3000', PREVIEW_TOKEN_SECRET: ' '.repeat(64) }), 'misconfigured');
});

// A fixed (shared) preview origin: dev only, unless explicitly allowed.
check('fixed origin refused in production unless ALLOW_SHARED_PREVIEW_ORIGIN=1', () => {
  const prodFixed = { ...base, NODE_ENV: 'production', PLATFORM_ORIGIN: 'https://app.example.com', PREVIEW_ORIGIN: 'https://example-preview.com' };
  assert.equal(mode(prodFixed), 'misconfigured');
  assert.match(getPreviewConfig(prodFixed).reason, /\{slug\}/);
  assert.equal(mode({ ...prodFixed, ALLOW_SHARED_PREVIEW_ORIGIN: 'true' }), 'misconfigured');
  assert.equal(mode({ ...prodFixed, ALLOW_SHARED_PREVIEW_ORIGIN: '1' }), 'separate');
  assert.equal(mode({ ...prodFixed, PREVIEW_ORIGIN: 'https://{slug}.example-preview.com' }), 'separate');
  assert.equal(mode({ ...base, NODE_ENV: 'development', PREVIEW_ORIGIN: 'http://127.0.0.1:3000' }), 'separate');
});

// Fixed preview origin.
const fixed = getPreviewConfig({ ...base, PREVIEW_ORIGIN: 'http://127.0.0.1:3000/' });
check('fixed origin: host matching', () => {
  assert.equal(fixed.mode, 'separate');
  assert.equal(previewOriginFor(fixed, 'captest'), 'http://127.0.0.1:3000');
  assert.equal(previewSlugForHost(fixed, '127.0.0.1:3000'), '*');
  assert.equal(isPreviewHost(fixed, 'localhost:3000'), false);
  assert.equal(isPreviewHost(fixed, '127.0.0.1:3001'), false);
  assert.equal(isPreviewHost(fixed, null), false);
});

// M7: per-project origin.
const perSlug = getPreviewConfig({ ...base, PREVIEW_ORIGIN: 'http://{slug}.localhost:3000' });
check('M7: {slug} pattern parses (dev)', () => {
  assert.equal(perSlug.mode, 'separate');
  assert.equal(previewOriginFor(perSlug, 'captest'), 'http://captest.localhost:3000');
  assert.equal(previewOriginFor(perSlug, 'proj-2fxpc3'), 'http://proj-2fxpc3.localhost:3000');
});
check('M7: host <-> slug binding', () => {
  assert.equal(previewSlugForHost(perSlug, 'captest.localhost:3000'), 'captest');
  assert.equal(previewSlugForHost(perSlug, 'CAPTEST.localhost:3000'), 'captest');
  assert.equal(previewSlugForHost(perSlug, 'localhost:3000'), null); // platform host
  assert.equal(previewSlugForHost(perSlug, 'captest.localhost:3001'), null);
  assert.equal(previewSlugForHost(perSlug, 'a.b.localhost:3000'), null);
  assert.equal(previewSlugForHost(perSlug, '-x.localhost:3000'), null);
  assert.equal(previewSlugForHost(perSlug, 'a_b.localhost:3000'), null);
  assert.equal(previewSlugForHost(perSlug, `${'a'.repeat(64)}.localhost:3000`), null);
  assert.equal(previewSlugForHost(perSlug, 'evil.com:3000'), null);
  assert.equal(previewSlugForHost(perSlug, 'xlocalhost:3000'), null);
});
check('M7: slug values that are not DNS labels get no origin', () => {
  assert.equal(previewOriginFor(perSlug, 'a_b'), null);
  assert.equal(previewOriginFor(perSlug, 'A'), null);
  assert.equal(previewOriginFor(perSlug, 'a'.repeat(64)), null);
});
const prod = getPreviewConfig({
  ...base,
  NODE_ENV: 'production',
  PLATFORM_ORIGIN: 'https://app.example.com',
  PREVIEW_ORIGIN: 'https://{slug}.example-preview.com',
});
check('M7: production pattern, default port', () => {
  assert.equal(prod.mode, 'separate');
  assert.equal(previewOriginFor(prod, 'captest'), 'https://captest.example-preview.com');
  assert.equal(previewSlugForHost(prod, 'captest.example-preview.com'), 'captest');
  assert.equal(previewSlugForHost(prod, 'app.example.com'), null);
  assert.equal(previewSlugForHost(prod, 'captest.example-preview.com.evil.com'), null);
});

// Tokens (L1: no user id; only slug + expiry).
const now = 1_800_000_000;
const { token, expiresAt } = mintPreviewToken(secret, 'captest', now);
check('L1: token payload is slug + expiry only', () => {
  const payload = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
  assert.deepEqual(Object.keys(payload).sort(), ['e', 's']);
  assert.equal(expiresAt, now + PREVIEW_TOKEN_TTL_SECONDS);
});
check('token is URL-path safe', () => assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/));
check('valid token verifies', () => assert.equal(verifyPreviewToken(secret, token, 'captest', now + 1), 'ok'));
check('wrong slug rejected', () => assert.equal(verifyPreviewToken(secret, token, 'other', now + 1), 'invalid'));
check('expired reported as expired', () => {
  assert.equal(verifyPreviewToken(secret, token, 'captest', now + PREVIEW_TOKEN_TTL_SECONDS), 'expired');
});
check('wrong secret rejected', () => assert.equal(verifyPreviewToken('ab'.repeat(32), token, 'captest', now + 1), 'invalid'));
check('tampered payload rejected', () => {
  const [, mac] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ s: 'captest', e: now + 99999999 })).toString('base64url');
  assert.equal(verifyPreviewToken(secret, `${forged}.${mac}`, 'captest', now + 1), 'invalid');
});
check('garbage rejected', () => {
  for (const t of ['', '.', 'a.b.c', 'abc', `${token}x`]) assert.equal(verifyPreviewToken(secret, t, 'captest', now + 1), 'invalid');
});

check('rewrite: boundaries', () => {
  const src = `src="/preview/captest/_expo/a.js" n="/preview/captest" j=\\"/preview/captest\\" t=\`/preview/captest\` x="/preview/captest2/a" q="/preview/captest?x" end /preview/captest`;
  const out = addTokenToBaseUrl(src, 'captest', 'TOK.EN');
  assert.equal(
    out,
    `src="/preview/captest/TOK.EN/_expo/a.js" n="/preview/captest/TOK.EN" j=\\"/preview/captest/TOK.EN\\" t=\`/preview/captest/TOK.EN\` x="/preview/captest2/a" q="/preview/captest/TOK.EN?x" end /preview/captest/TOK.EN`
  );
});

check('headers', () => {
  const h = previewSecurityHeaders('http://localhost:3000');
  assert.match(h['Content-Security-Policy'], /frame-ancestors http:\/\/localhost:3000$/);
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.equal(h['Referrer-Policy'], 'no-referrer');
});
check('expired page posts to the platform origin only', () => {
  const html = expiredPreviewPage('http://localhost:3000');
  assert.ok(html.includes(`parent.postMessage("${PREVIEW_EXPIRED_MESSAGE}","http://localhost:3000")`));
});

// Optional: run the rewrite over a real export (read only) and confirm no
// un-tokened base URL is left.
const dist = process.argv[2];
if (dist) {
  const slug = path.basename(path.dirname(path.resolve(dist)));
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(html|js|css|json)$/.test(e.name)) files.push(p);
    }
  })(dist);
  let total = 0;
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    const before = text.split(`/preview/${slug}`).length - 1;
    const out = addTokenToBaseUrl(text, slug, token);
    const after = out.split(`/preview/${slug}/${token}`).length - 1;
    const leftover = out.split(`/preview/${slug}`).length - 1 - after;
    assert.equal(after, before, `${f}: rewrote ${after} of ${before}`);
    assert.equal(leftover, 0, `${f}: ${leftover} occurrences left without token`);
    total += before;
  }
  console.log(`ok - real export ${slug}: ${files.length} text files, ${total} base-URL occurrences all tokenised`);
  passed++;
}

console.log(`${passed} checks passed`);

// Offline check of lib/dashboard-guards.ts: the dashboard's cross-site
// refusal (F4) and the strict pause-state parser that makes a corrupt state
// file fail closed (F5). No network, no database.
// Run: node scripts/probe-dashboard-guards.mjs   (Node >= 23.6 loads the .ts module directly)
import assert from 'node:assert/strict';
import { crossSiteProblem, parseDashboardState } from '../lib/dashboard-guards.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

const base = { contentType: 'application/json', origin: 'http://localhost:3000', secFetchSite: 'same-origin', host: 'localhost:3000', platformOrigin: null };

check('F4: same-origin JSON requests pass', () => {
  assert.equal(crossSiteProblem(base), null);
  assert.equal(crossSiteProblem({ ...base, contentType: 'application/json; charset=utf-8' }), null);
  assert.equal(crossSiteProblem({ ...base, secFetchSite: null }), null);
  assert.equal(crossSiteProblem({ ...base, origin: null }), null);
  assert.equal(crossSiteProblem({ ...base, host: 'internal:3000', platformOrigin: 'http://localhost:3000' }), null);
});

check('F4: cross-site, form posts and header-less requests are refused', () => {
  assert.equal(crossSiteProblem({ ...base, origin: 'https://evil.example' , secFetchSite: 'cross-site' }), 'sec-fetch-site');
  assert.equal(crossSiteProblem({ ...base, origin: 'https://evil.example', secFetchSite: null }), 'origin');
  assert.equal(crossSiteProblem({ ...base, secFetchSite: 'same-site' }), 'sec-fetch-site');
  assert.equal(crossSiteProblem({ ...base, origin: 'http://localhost:3000.evil.example', secFetchSite: null }), 'origin');
  assert.equal(crossSiteProblem({ ...base, origin: 'null', secFetchSite: null }), 'origin');
  for (const ct of [null, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonp']) {
    assert.equal(crossSiteProblem({ ...base, contentType: ct }), 'content-type', String(ct));
  }
  assert.equal(crossSiteProblem({ ...base, origin: null, secFetchSite: null }), 'origin missing');
});

check('F5: only an exact state shape parses; anything else is corrupt', () => {
  assert.deepEqual(parseDashboardState('{"pausedAt":null,"log":[]}'), { ok: true, state: { pausedAt: null, log: [] } });
  const at = '2026-12-10T10:00:00.000Z';
  assert.equal(parseDashboardState(JSON.stringify({ pausedAt: at, log: [{ at, text: 'x' }] })).ok, true);
  for (const bad of ['', '{', 'null', '[]', '{}', '{"pausedAt":"soon","log":[]}', '{"pausedAt":null}', '{"pausedAt":1,"log":[]}', '{"pausedAt":null,"log":[{"at":1}]}', '{"pausedAt":null,"log":{}}']) {
    assert.deepEqual(parseDashboardState(bad), { ok: false }, bad);
  }
});

console.log(`\n${passed} passed`);

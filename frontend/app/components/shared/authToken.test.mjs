import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The app imports without extensions, which Node alone doesn't resolve.
registerHooks({ resolve: (s, c, next) => next(s === './apiBase' ? './apiBase.ts' : s, c) });
const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
const { authedFetch, refreshAccessToken } = await import('./authToken.ts');

let refresh;
beforeEach(() => {
  store.set('access_token', 'old');
  globalThis.fetch = async (url, o) => String(url).endsWith('/auth/refresh') ? refresh()
    : new Response('{}', { status: o.headers.Authorization === 'Bearer new' ? 200 : 401 });
});

test('an expired token is renewed and the request retried', async () => {
  refresh = async () => new Response('{"access_token":"new"}');
  assert.equal((await authedFetch('/x')).status, 200);
});
test('only a refused refresh reads as signed out', async () => {
  refresh = async () => new Response('{}', { status: 401 });
  assert.equal(await refreshAccessToken(), null);
  assert.equal((await authedFetch('/x')).status, 401);
});
test('a refresh that could not be asked throws and keeps the token', async () => {
  refresh = async () => new Response('', { status: 502 });
  await assert.rejects(authedFetch('/x'));
  refresh = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(authedFetch('/x'));
  assert.equal(store.get('access_token'), 'old');
});

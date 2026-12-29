import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorDetail, isTaken, nextCode } from './apiError.ts';

const none = () => false;

test('a refused code moves on instead of being suggested again', () => {
  assert.equal(nextCode('PO-2026-12-00005', none), 'PO-2026-12-00006');
  assert.equal(nextCode('ABC-1', none), 'ABC-2');
  assert.equal(nextCode('ABC', none), 'ABC-1');
  assert.equal(nextCode('ABC', c => c === 'ABC-1'), 'ABC-2');
});
test('the reason is the server\'s, else the fallback with the status', async () => {
  const res = new Response('{"detail":"why"}', { status: 400 });
  assert.equal(await errorDetail(res, 'x'), 'why');
  assert.deepEqual(await res.json(), { detail: 'why' }); // still readable by the caller
  assert.equal(await errorDetail(new Response('<html>', { status: 502 }), 'Failed'), 'Failed (HTTP 502)');
});
test('only a taken code counts as taken', () => {
  assert.ok(isTaken("PO Number 'X' already exists"));
  assert.ok(!isTaken("Line 1: production has started, so its quantity can't change"));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrames, settledWeight } from './scaleProtocol.ts';

test('parses a stable frame', () => {
  assert.deepEqual(parseFrames('=  14.05B\r'), { frames: [{ weight: 14.05, stable: true, zero: false }], rest: '' });
});
test('status bits: @ moving, A zero settling, C zero stable', () => {
  const { frames } = parseFrames('=   9.40@\r=   0.00A\r=   0.00C\r');
  assert.deepEqual(frames.map(f => [f.stable, f.zero]), [[false, false], [false, true], [true, true]]);
});
test('drops truncated frames and junk, keeps the partial tail', () => {
  const { frames, rest } = parseFrames('  0\x00=   =   0.00C\r=  14.0');
  assert.deepEqual(frames.map(f => f.weight), [0]);
  assert.equal(rest, '=  14.0');
});
test('a frame split across two chunks parses once joined', () => {
  const a = parseFrames('=  14.0');
  const b = parseFrames(a.rest + '5B\r');
  assert.deepEqual(b.frames.map(f => f.weight), [14.05]);
});
test('negative weight parses as negative', () => {
  assert.equal(parseFrames('=  -0.05B\r').frames[0].weight, -0.05);
});
const r = (weight, status, at = 0) => ({ weight, at, stable: (status & 2) > 0, zero: (status & 1) > 0 });
test('settled after 3 stable frames within one step', () => {
  assert.equal(settledWeight([r(14.1, 2), r(14.05, 2), r(14.1, 2)]), 14.1);
});
test('not settled while any of the last 3 is moving', () => {
  assert.equal(settledWeight([r(14.1, 2), r(14.05, 0), r(14.1, 2)]), null);
  assert.equal(settledWeight([r(14.1, 2), r(14.1, 2)]), null);
});
test('never settles on zero, negative, or a spread wider than one step', () => {
  assert.equal(settledWeight([r(0, 3), r(0, 3), r(0, 3)]), null);
  assert.equal(settledWeight([r(-0.05, 2), r(-0.05, 2), r(-0.05, 2)]), null);
  assert.equal(settledWeight([r(14.0, 2), r(14.05, 2), r(14.1, 2)]), null);
});

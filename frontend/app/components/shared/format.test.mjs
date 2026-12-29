import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtInt, fmtMoney, fmtPct, fmtQty, fmtQtyFixed, formatDateWith } from './format.ts';

const D = { year: 'numeric', month: 'numeric', day: 'numeric' };
const T = { hour: '2-digit', minute: '2-digit' };
const timeZone = 'Asia/Jakarta';

test('cached number formats print what toLocaleString printed', () => {
  for (const v of [0, -0.5, 1234.5678, 1e7]) for (const l of [undefined, 'id-ID', 'en-US']) {
    assert.equal(fmtQty(v, 3, l), v.toLocaleString(l, { maximumFractionDigits: 3 }));
    assert.equal(fmtQtyFixed(v, 3, l), v.toLocaleString(l, { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
    assert.equal(fmtInt(v, l), Math.round(v).toLocaleString(l, { maximumFractionDigits: 0 }));
  }
  assert.equal(fmtMoney('1234.5'), '1,234.50');
  assert.equal(fmtPct('x'), '0%');
});
test('cached date formats print what toLocale*String printed', () => {
  const d = new Date('2026-12-28T23:05:09Z');
  assert.equal(formatDateWith(d, { ...D, timeZone }), d.toLocaleDateString(undefined, { timeZone }));
  assert.equal(formatDateWith(d, { ...T, timeZone }), d.toLocaleTimeString([], { ...T, timeZone }));
  assert.equal(
    formatDateWith(d, { ...D, hour: 'numeric', minute: 'numeric', second: 'numeric', timeZone }),
    d.toLocaleString(undefined, { timeZone }));
  assert.equal(formatDateWith(d, { dateStyle: 'short', timeStyle: 'short', timeZone }, 'id-ID'),
    d.toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short', timeZone }));
});
test('06:00 in Jakarta is already that day, where UTC still says yesterday', () => {
  const d = new Date('2026-12-29T06:00:00+07:00');
  assert.equal(d.toISOString().slice(0, 10), '2026-12-28');
  assert.equal(formatDateWith(d, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }, 'en-CA'), '2026-12-29');
});
test('a bad date or timezone does not throw', () => {
  assert.equal(formatDateWith(new Date('nope'), D), 'Invalid Date');
  assert.equal(formatDateWith(new Date(0), { ...D, timeZone: 'Nope/Zone' }), new Date(0).toLocaleDateString());
});

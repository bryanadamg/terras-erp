import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stampTable } from './useTableCards.ts';

const cell = (text, o = {}) => ({ textContent: text, colSpan: 1, rowSpan: 1, dataset: {}, querySelector: () => o.control ?? null, ...o });
const table = (heads, rows, o = {}) => ({
  dataset: {}, closest: () => null, tFoot: null,
  tHead: { rows: [{ cells: heads.map(h => cell(h)) }], querySelector: () => null },
  tBodies: [{ rows: rows.map(cells => ({ cells })) }], ...o,
});
const roles = row => row.cells.map(c => c.dataset.cell);

test('cells get their column label and a role', () => {
  const t = table(['', '#', 'Code▲', 'Qty', 'Note', 'Actions'], [
    [cell('', { control: {} }), cell('1'), cell('A-1'), cell('5'), cell('—'), cell('', { control: {} })],
    [cell('details', { colSpan: 6 })],
  ]);
  stampTable(t);
  const [row, detail] = t.tBodies[0].rows;
  assert.equal(t.dataset.cards, 'plain');
  assert.deepEqual(roles(row), ['lead', 'field', 'title', 'field', 'empty', 'actions']);
  assert.equal(row.cells[3].dataset.label, 'Qty');
  assert.deepEqual(roles(detail), ['full']);
});
test('a rowSpan above shifts the labels of the rows it covers', () => {
  const t = table(['Order', 'Customer', 'Item', 'Qty'], [
    [cell('SO-1', { rowSpan: 2 }), cell('ACME', { rowSpan: 2 }), cell('X'), cell('1')],
    [cell('Y'), cell('2')],
    [cell('SO-2'), cell('B'), cell('Z'), cell('3')],
  ]);
  stampTable(t);
  const rows = t.tBodies[0].rows;
  assert.deepEqual(rows[1].cells.map(c => c.dataset.label), ['Item', 'Qty']);
  assert.deepEqual(roles(rows[2]), ['title', 'field', 'field', 'field']);
});
test('narrow and opted-out tables stay tables', () => {
  const narrow = table(['A', 'B', 'C'], []), out = table(['A', 'B', 'C', 'D'], [], { closest: () => ({}) });
  stampTable(narrow); stampTable(out);
  assert.equal(narrow.dataset.cards, undefined);
  assert.equal(out.dataset.cards, undefined);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { comparisonItems } from '../browser-psi/psi.mjs';
import { reviewList } from './list-review.mjs';

test('blank lines, trimmed entries and repeated occurrences follow exact matching', () => {
  const review = reviewList(' A \r\n\r\na\nA\r A \r\nB\n\t');
  assert.equal(review.count, '3 of 128 distinct items · 125 remaining');
  assert.equal(review.duplicates, '2 duplicates');
  assert.deepEqual(review.warnings, ['Duplicate entries on lines 4, 5. Each item counts once.']);
  assert.equal(review.error, '');
  assert.equal(reviewList('A\nA').duplicates, '1 duplicate');
  assert.equal(reviewList(' \n\t').warnings.length, 1);
  assert.deepEqual(reviewList(''), {
    count: '0 of 128 distinct items · 128 remaining', duplicates: '0 duplicates', error: '', warnings: [],
  });
});

test('invisible characters, nonstandard spacing and composed characters stay distinct', () => {
  const items = ['demo', 'de\u200bmo', 'de\u202emo', 'de mo', 'de  mo', 'de\tmo', 'de\u00a0mo',
    'caf\u00e9', 'cafe\u0301', '東京', '🧭'];
  const text = items.join('\n');
  const review = reviewList(text);
  assert.equal(review.count, '11 of 128 distinct items · 117 remaining');
  assert.equal(review.duplicates, '0 duplicates');
  assert.equal(review.error, '');
  assert.equal(review.warnings.length, 3);
  assert.match(review.warnings[0], /Lines 2, 3 .*hidden characters/);
  assert.match(review.warnings[1], /Lines 5, 6, 7 .*spacing/);
  assert.match(review.warnings[2], /Line 9 .*Unicode/);
  assert.deepEqual(comparisonItems(text), items);
});

test('no pasted entries in feedback and line hints stay bounded even for many duplicates', () => {
  const item = '<img src=x>DEMO-MARKER\u200b';
  const review = reviewList(Array(500).fill(item).join('\n'));
  assert.equal(review.duplicates, '499 duplicates');
  assert.match(review.warnings[0], /lines 2, 3, 4, 5 and 495 more/);
  assert.doesNotMatch(JSON.stringify(review), /DEMO-MARKER|<img|\u200b/);
  assert.ok(JSON.stringify(review).length < 500);
});

test('the display limit and over-limit rejection agree with the matching engine', () => {
  const list = Array.from({length:128}, (_, i) => 'item-' + i).join('\n');
  assert.equal(comparisonItems(list).length, 128);
  const full = reviewList(list + '\nitem-1');
  assert.equal(full.count, '128 of 128 distinct items · 0 remaining');
  assert.equal(full.error, '');
  const excess = list + '\nextra';
  const review = reviewList(excess);
  assert.equal(review.count, '129 of 128 distinct items · 1 over limit');
  assert.equal(review.error, 'Enter no more than 128 distinct items.');
  assert.throws(() => comparisonItems(excess), { message: review.error });
});

test('oversized or malformed pasted text gives the original comparison error', () => {
  const valid = 'A'.repeat(16_384);
  assert.equal(reviewList(valid).error, '');
  assert.equal(comparisonItems(valid).length, 1);
  const oversized = reviewList(valid + 'B');
  assert.equal(oversized.count, '');
  assert.equal(oversized.duplicates, '');
  assert.match(oversized.error, /too long/);
  for (const text of [valid + 'B', '\ud800', '\udfff']) {
    const {error} = reviewList(text);
    assert.ok(error);
    assert.throws(() => comparisonItems(text), { message: error });
  }
});

test('mixed line endings and surrounding whitespace agree with the protocol across 128 list sizes', () => {
  const separators = ['\n', '\r', '\r\n'];
  for (let n = 1; n <= 128; n++) {
    const rows = Array.from({length:n}, (_, i) => 'sample-' + i);
    const text = rows.map((row, i) => '  ' + row + '  ' + separators[i % 3] + row + '\t\n\n').join('');
    const review = reviewList(text);
    const actual = comparisonItems(text);
    assert.deepEqual(actual, rows);
    assert.equal(review.error, '');
    assert.equal(parseInt(review.count, 10), actual.length);
    assert.equal(parseInt(review.duplicates, 10), n);
  }
});

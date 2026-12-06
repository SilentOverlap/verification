import test from 'node:test';
import assert from 'node:assert/strict';
import { intersectSamples } from './dist/compare.mjs';

test('returns the exact distinct intersection in first-list order', () => {
  assert.deepEqual(intersectSamples(' b \r\na\nb\rc\n', 'a\n b\n c\nc'), ['b', 'a', 'c']);
});

test('handles empty and disjoint lists without returning nonmatches', () => {
  assert.deepEqual(intersectSamples('Alpha\nBeta', 'alpha\nGamma'), []);
  assert.deepEqual(intersectSamples('\r\n ', 'Gamma'), []);
});

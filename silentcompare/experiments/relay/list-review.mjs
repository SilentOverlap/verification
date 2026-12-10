import { comparisonItems } from '../browser-psi/psi.mjs';

// Display thresholds are checked against the comparison engine in tests.
// Keep the engine's validation authoritative, including for pasted text.
const capacity = 128;
const maxLength = 16_384;
const locationLimit = 4;

function locations(lines) {
  const visible = lines.slice(0, locationLimit).join(', ');
  const extra = lines.length - locationLimit;
  return (lines.length === 1 ? 'Line ' : 'Lines ') + visible + (extra > 0 ? ' and ' + extra + ' more' : '');
}

// Return only counts and non-sensitive guidance. Do not normalize or retain
// the values that will be submitted to the existing exact-match protocol.
export function reviewList(text) {
  let error = '';
  try {
    comparisonItems(text);
  } catch (invalid) {
    error = invalid.message;
  }
  if (typeof text !== 'string' || text.length > maxLength) {
    return { count: '', duplicates: '', warnings: [], error };
  }
  const seen = new Set();
  const repeats = [], hidden = [], spacing = [], spelling = [];
  for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
    const item = line.trim();
    if (!item) continue;
    if (seen.has(item)) repeats.push(index + 1);
    else seen.add(item);
    if (/[\p{Cf}\p{Cc}]/u.test(item.replaceAll('\t', ''))) hidden.push(index + 1);
    if (/ {2}|[^\S ]/u.test(item)) spacing.push(index + 1);
    if (item.normalize('NFC') !== item) spelling.push(index + 1);
  }
  const warnings = [];
  if (repeats.length) warnings.push('Duplicate entries on ' + locations(repeats).toLowerCase() + '. Each item counts once.');
  if (hidden.length) warnings.push(locations(hidden) + ' — hidden characters can affect matching.');
  if (spacing.length) warnings.push(locations(spacing) + ' — check unusual spacing or tabs within entries.');
  if (spelling.length) warnings.push(locations(spelling) + ' — different Unicode spellings can look identical but fail to match.');
  if (!seen.size && text.length) warnings.push('Blank lines are ignored. This list has no items to match.');
  const remaining = capacity - seen.size;
  return {
    count: seen.size + ' of ' + capacity + ' distinct items · ' +
      (remaining < 0 ? -remaining + ' over limit' : remaining + ' remaining'),
    duplicates: repeats.length + (repeats.length === 1 ? ' duplicate' : ' duplicates'),
    warnings, error,
  };
}

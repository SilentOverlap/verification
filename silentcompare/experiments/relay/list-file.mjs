import { comparisonItems } from '../browser-psi/psi.mjs';

const limit = 64 * 1024;
const invalidCSV = 'Check the CSV quotes and columns. Each row must fit on one line and have the same number of columns.';

// One physical line must correspond to one record. Never split a quoted
// multiline value into extra items or guess which delimiter the user meant.
function csvRow(line) {
  const row = [];
  let i = 0;
  while (true) {
    if (row.length >= 32) throw Error('Choose a CSV file with 32 columns or fewer.');
    let value = '';
    if (line[i] === '"') {
      i++;
      while (true) {
        if (i >= line.length) throw Error(invalidCSV);
        if (line[i] !== '"') value += line[i++];
        else if (line[++i] === '"') { value += '"'; i++; }
        else break;
      }
      if (i < line.length && line[i] !== ',') throw Error(invalidCSV);
    } else {
      const start = i;
      while (i < line.length && line[i] !== ',') {
        if (line[i++] === '"') throw Error(invalidCSV);
      }
      value = line.slice(start, i);
    }
    row.push(value);
    if (i === line.length) return row;
    i++;
  }
}

export async function readListFile(file) {
  if (!/\.(csv|txt)$/i.test(file.name)) throw Error('Choose a .txt or .csv file.');
  if (file.size > limit) throw Error('Choose a file up to 64 KB.');
  let text;
  try {
    const bytes = await file.arrayBuffer();
    text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    if (text.includes('\0')) throw Error();
  } catch {
    throw Error('Could not read this file. Save it as UTF-8 text or CSV and try again.');
  }
  const csv = /\.csv$/i.test(file.name);
  const rows = [];
  for (const line of text.split(/\r\n?|\n/)) {
    if (!line.trim()) continue;
    const row = csv ? csvRow(line) : [line];
    if (rows.length && row.length !== rows[0].length) throw Error(invalidCSV);
    rows.push(row);
  }
  if (!rows.length) throw Error('This file contains no items.');
  return {csv, rows};
}

export function appendColumn(draft, rows, column, skipHeader) {
  if (!Number.isInteger(column) || column < 0 || column >= rows[0].length) throw Error('Choose a column.');
  const values = rows.slice(skipHeader ? 1 : 0).map(row => row[column]).filter(value => value.trim());
  if (!values.length) throw Error('No items in this selection.');
  const text = (draft && !draft.endsWith('\n') ? draft + '\n' : draft) + values.join('\n');
  const count = comparisonItems(text).length;
  return {text, values, count};
}

export function removeDuplicates(text) {
  const seen = new Set();
  return text.split(/\r\n?|\n/).filter(line => {
    const key = line.trim();
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join('\n');
}

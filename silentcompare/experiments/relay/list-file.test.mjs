import test from 'node:test';
import assert from 'node:assert/strict';
import { comparisonItems } from '../browser-psi/psi.mjs';
import { readListFile, appendColumn, removeDuplicates } from './list-file.mjs';

const read = (text, name = 'sample.csv') => readListFile(new File([text], name));

test('CSV preserves quoted commas, escaped quotes, exact spelling and empty columns', async () => {
  const {rows} = await read('\ufeffid,label,notes\r\n1,"Jones, Avery",\r2,"""quoted""",X\n\n3,雪,🌙\n4,,');
  assert.deepEqual(rows[1], ['1','Jones, Avery','']);
  assert.equal(appendColumn('old', rows, 1, true).text, 'old\nJones, Avery\n"quoted"\n雪');
  assert.equal(appendColumn('', rows, 2, false).text, 'notes\nX\n🌙');
  assert.throws(() => appendColumn('', rows, -1, false), /column/);
});

test('TXT treats commas and quotation marks literally and never evaluates spreadsheet syntax', async () => {
  const {csv,rows} = await read(' A,B \r\n"Z"\n=1+1\n\t\n', 'DEMO.TXT');
  assert.equal(csv,false);
  assert.equal(appendColumn('draft\n',rows,0,false).text,'draft\n A,B \n"Z"\n=1+1');
});

test('reject unreadable, empty, unbounded and ambiguous files without including data in errors', async () => {
  for (const value of ['a,"unclosed', 'a,"two\nlines"', '"x"extra', '1,2\n3', 'a"b', ','.repeat(32)]) {
    await assert.rejects(read(value), /columns|quotes/);
  }
  for (const value of ['\0', new Uint8Array([0xff,0xfe,0x41])]) await assert.rejects(read(value), /UTF-8/);
  await assert.rejects(read('\t\r\n  '), /no items/);
  await assert.rejects(read('example','sample.xls'), /Choose/);
  await assert.rejects(readListFile({size:65537, name:'large.csv',arrayBuffer(){assert.fail()}}), /64 KB/);
  assert.throws(() => appendColumn('', [['title'],[' ']],0,true), /No items/);
});

test('combined limits apply without truncation and duplicates consume one slot', () => {
  const draft = Array.from({length:128}, (_,i)=>String(i)).join('\n');
  assert.equal(appendColumn(draft,[[' 1 ']],0,false).count,128);
  assert.throws(()=>appendColumn(draft,[['extra']],0,false), /128/);
  assert.throws(()=>appendColumn('x'.repeat(16384),[['a']],0,false), /long/);
});

test('duplicate removal preserves matching and the first spelling across 128 generated lists', () => {
  assert.equal(removeDuplicates(' A \n\nA\na\nB \rB'),' A \n\na\nB ');
  for (let i=1;i<=128;i++) {
    const draft = Array.from({length:i},(_,j)=>'  test ' + j + ' \r\ntest ' + j + '\n').join('');
    assert.deepEqual(comparisonItems(removeDuplicates(draft)),comparisonItems(draft));
  }
  assert.equal(removeDuplicates('a\nA\ná\ná\na\nA'), 'a\nA\ná\ná');
});

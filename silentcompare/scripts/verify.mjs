import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const base = 'https://silentoverlap.com/compare-preview/';
const names = ['relay-session.js','psi-worker.js','navigation.mjs','style.css'];
const rows = (await readFile('SHA256SUMS.txt','utf8')).trim().split(/\r?\n/);
assert.equal(rows.length,names.length);
const live = process.argv.includes('--live');
let html = await readFile('.preview/relay-session.html','utf8');
async function download(name) {
  const r=await fetch(base+name,{redirect:'error',signal:AbortSignal.timeout(15000)});
  assert.equal(r.status,200,name);
  return Buffer.from(await r.arrayBuffer());
}
for (const [index,name] of names.entries()) {
  const bytes = await readFile('.preview/'+name);
  const sum = createHash('sha256').update(bytes).digest('hex');
  assert.equal(rows[index],sum+'  '+name,name);
  if (name !== 'psi-worker.js') {
    const ref = '"./' + name + '"';
    assert.equal(html.split(ref).length, 2, 'Expected one reference to ' + name);
    const digest = createHash('sha384').update(bytes).digest('base64');
    html = html.replace(ref, ref + ' integrity="sha384-' + digest + '"');
  }
  if(live) assert.ok(bytes.equals(await download(name)),'Live mismatch for '+name);
  console.log(name,live?'matches snapshot and live site':'matches snapshot');
}
const page = Buffer.from(html);
assert.equal(createHash('sha256').update(page).digest('hex'),
  '840d596e5f4419ed86e8d8083a2807dfed847792adf7bc7cb3c92c8999363ab6', 'Comparison page changed');
if (live) assert.ok(page.equals(await download('relay-session.html')), 'Live comparison page changed');
console.log('relay-session.html',live?'matches snapshot and live site':'matches snapshot');

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createPreview } from '../../scripts/serve-preview.mjs';

let browser;
before(async () => {
  const edge = process.platform === 'win32' && !existsSync(chromium.executablePath());
  browser = await chromium.launch(edge ? { channel: 'msedge' } : {});
});
after(async () => { await browser?.close(); });

async function openPair(t) {
  const server = createPreview(new URL('../../.preview/', import.meta.url));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const pages = [];
  let violations = 0;
  let writes = 0;
  let requests = 0;
  t.after(async () => {
    await Promise.all(pages.map(page => page.close()));
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    assert.equal(violations, 0, 'Unexpected script failure, request or plaintext disclosure');
  });
  for (const width of [320, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 750 }, serviceWorkers: 'block' });
    pages.push(page);
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => violations++);
    await page.clock.install();
    await page.route('**/*', route => {
      requests++;
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin || url.search || url.hash ||
          /REVIEW-FIXTURE|Karaoke|Bowling|Mini golf/.test(request.url() + (request.postData() || '') + JSON.stringify(request.headers()))) {
        violations++;
        return route.abort();
      }
      if (request.method() === 'PUT') writes++;
      return route.continue();
    });
  }
  const [a, b] = pages;
  await a.goto(origin + '/relay-session.html');
  await a.click('#create');
  await a.locator('#outbound').waitFor();
  await b.goto(await a.inputValue('#outbound'));
  await b.click('#join');
  await Promise.all(pages.map(page => page.locator('#codes-match').waitFor()));
  assert.ok((await a.textContent('#verification-code')) === (await b.textContent('#verification-code')));
  for (const page of pages) {
    assert.ok(await page.isHidden('#list-review'));
    await page.click('#codes-match');
    await page.locator('#incoming').waitFor();
    assert.ok(await page.locator('#incoming').evaluate(el => el === document.activeElement));
  }
  const beforeEditing = requests;
  return { a, b, pages, writes: () => writes, requestsSincePairing: () => requests - beforeEditing };
}

async function counts(page, distinct, duplicates) {
  await page.locator('#list-count').waitFor();
  const summary = await page.innerText('#list-count');
  assert.deepEqual(summary.match(/\d+/g)?.map(Number), [distinct, 128, 128 - distinct]);
  assert.match(await page.innerText('#duplicate-count'), new RegExp('^' + duplicates + ' duplicate', 'i'));
}

async function cleared(page) {
  for (const id of ['file-status', 'import-count', 'import-preview', 'file-column']) {
    assert.equal(await page.textContent('#' + id), '');
  }
  assert.equal(await page.inputValue('#list-file'), '');
  assert.ok(await page.isHidden('#import-dialog'));
  assert.equal(await page.inputValue('#incoming'), '');
  assert.ok(await page.isHidden('#list-review'));
  for (const id of ['list-count', 'duplicate-count', 'list-warnings', 'list-error']) {
    assert.equal((await page.textContent('#' + id)).trim(), '');
  }
}

test('typing and samples update accessible local counts without sending draft details', { timeout: 30000 }, async t => {
  const { a, b, pages, requestsSincePairing } = await openPair(t);
  for (const page of pages) {
    await counts(page, 0, 0);
    await page.locator('#load-sample').press('Enter');
    await counts(page, 3, 0);
    assert.ok(await page.isDisabled('#load-sample'));
    await page.fill('#incoming', '');
    await counts(page, 0, 0);
    assert.ok(await page.isEnabled('#load-sample'));
  }
  const value = ' REVIEW-FIXTURE-A \n\nREVIEW-FIXTURE-A\nreview-fixture-a\nREVIEW-FIXTURE-A\n';
  await a.keyboard.insertText(value);
  await counts(a, 2, 2);
  await counts(b, 0, 0);
  assert.equal(await a.inputValue('#incoming'), value);
  const review = await a.innerText('#list-review');
  assert.doesNotMatch(review, /review-fixture/i);
  assert.match(review, /\b3\b.*\b5\b/s);
  const describedBy = await a.getAttribute('#incoming', 'aria-describedby');
  assert.match(describedBy, /\blist-(?:review|count)\b/);
  assert.ok(await a.evaluate(() => document.querySelector('#list-review [aria-live], #list-review[aria-live], #list-review [role=status], #list-review[role=status]') !== null));
  await a.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(requestsSincePairing(), 0, 'No network activity expected while editing samples or drafts');
  assert.deepEqual(await a.evaluate(async () => [
    localStorage.length, sessionStorage.length, (await indexedDB.databases()).length,
    (await caches.keys()).length, document.cookie.length,
  ]), [0, 0, 0, 0, 0]);
});

const fixture = (text, ext='csv') => ({
  name: 'REVIEW-FIXTURE.' + ext, mimeType: ext === 'csv' ? 'text/csv' : 'text/plain', buffer: Buffer.from(text),
});

test('local import appends only the chosen column and keeps duplicate removal private', {timeout: 45000}, async t => {
  const { a, b, pages, requestsSincePairing } = await openPair(t);
  await a.fill('#incoming','old');
  const chooser = a.waitForEvent('filechooser');
  await a.click('#choose-file');
  await (await chooser).setFiles(fixture('unused,heading\r\nREVIEW-FIXTURE-1,"x,y"\r\nREVIEW-FIXTURE-2,old\r\nREVIEW-FIXTURE-3,<b>demo</b>'));
  await a.selectOption('#file-column','1');
  await a.check('#skip-header');
  assert.equal(await a.textContent('#import-preview'),'x,y\nold\n<b>demo</b>');
  assert.equal(await a.locator('#import-preview b').count(),0);
  assert.ok(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth));
  await a.click('#add-file');
  await counts(a,3,1);
  await a.locator('#deduplicate').press('Enter');
  await counts(a,3,0);
  assert.equal(await a.inputValue('#incoming'),'old\nx,y\n<b>demo</b>');
  assert.equal(await a.textContent('#import-preview'),'');
  await b.setInputFiles('#list-file',fixture('heading\nx,y\nREVIEW-FIXTURE-1','txt'));
  await b.click('#add-file');
  assert.equal(requestsSincePairing(),0);
  for (const page of pages) {
    await page.getByRole('button',{name:'Agree and compare'}).click();
    await cleared(page);
  }
  for (const page of pages) {
    await page.locator('#result').waitFor({timeout:20000});
    assert.deepEqual(await page.locator('#matches li').allTextContents(), ['x,y']);
  }
});

test('cancel, parse errors, column overflow and expiry never overwrite a draft or retain the file', {timeout:30000}, async t => {
  const {a,requestsSincePairing} = await openPair(t);
  await a.fill('#incoming','old');
  await a.setInputFiles('#list-file',fixture('"missing'));
  await a.getByText(/Check the CSV/).waitFor();
  assert.equal(await a.inputValue('#incoming'),'old');
  const rows = Array.from({length:128},(_,i)=>i + ',REVIEW-FIXTURE').join('\n');
  await a.setInputFiles('#list-file',fixture(rows));
  await a.getByText(/Enter no more/).waitFor();
  assert.ok(await a.isDisabled('#add-file'));
  await a.keyboard.press('Escape');
  await a.locator('#import-dialog').waitFor({state:'hidden'});
  assert.equal(await a.inputValue('#incoming'),'old');
  assert.equal(await a.textContent('#file-column'),'');
  await a.setInputFiles('#list-file',fixture(rows));
  await a.selectOption('#file-column','1');
  assert.ok((await a.textContent('#import-preview')).includes('REVIEW-FIXTURE'));
  await a.clock.fastForward(601000);
  await a.getByText(/This session expired/).waitFor();
  await cleared(a);
  assert.equal(requestsSincePairing(),0);
});

test('a file read completing after expiry cannot restore the preview', {timeout:30000}, async t => {
  const {a} = await openPair(t);
  await a.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function() {
      const bytes = await read.call(this);
      return new Promise(resolve => {window.releaseFile = () => resolve(bytes);});
    };
  });
  await a.setInputFiles('#list-file',fixture('REVIEW-FIXTURE,other'));
  await a.waitForFunction(()=>!!window.releaseFile);
  assert.ok(await a.isDisabled('#advance button[type=submit]'));
  await a.clock.fastForward(601000);
  await a.evaluate(()=>window.releaseFile());
  await a.getByText(/This session expired/).waitFor();
  await cleared(a);
});

test('warnings show line numbers without changing text or broadening exact matches', { timeout: 40000 }, async t => {
  const { a, b, pages, writes } = await openPair(t);
  const left = ['REVIEW-FIXTURE-shared', 'REVIEW-FIXTURE-\u200bsecret', 'Caf\u00e9', 'Cafe\u0301', 'Mini  golf'];
  const right = ['REVIEW-FIXTURE-shared', 'REVIEW-FIXTURE-secret', 'Cafe\u0301', 'Mini golf'];
  await a.fill('#incoming', left.join('\n'));
  await b.fill('#incoming', right.join('\n'));
  await counts(a, 5, 0);
  const warnings = await a.innerText('#list-warnings');
  assert.match(warnings, /\b2\b/);
  assert.match(warnings, /\b4\b/);
  assert.match(warnings, /\b5\b/);
  assert.doesNotMatch(warnings, /REVIEW-FIXTURE|Cafe|golf/);
  assert.equal(await a.inputValue('#incoming'), left.join('\n'));
  assert.equal(writes(), 0);
  for (const page of pages) {
    await page.getByRole('button', { name: 'Agree and compare' }).click();
    await cleared(page);
  }
  for (const page of pages) {
    await page.locator('#result').waitFor({ timeout: 20000 });
    assert.deepEqual((await page.locator('#matches li').allTextContents()).sort(), [left[0], left[3]].sort());
  }
});

test('128 distinct entries plus repeats fit, excess and overlong drafts can be corrected locally', { timeout: 30000 }, async t => {
  const { a, writes } = await openPair(t);
  const lines = Array.from({ length: 128 }, (_, i) => 'REVIEW-FIXTURE-' + i);
  const limit = [...lines, lines[2], ' ' + lines[2] + ' '].join('\n');
  await a.fill('#incoming', limit);
  await counts(a, 128, 2);
  for (const draft of [limit + '\nREVIEW-FIXTURE-extra', 'a'.repeat(16385)]) {
    await a.fill('#incoming', draft);
    await a.locator('#list-error').waitFor();
    assert.ok((await a.innerText('#list-error')).trim());
    if (draft.length > 16384) {
      assert.equal((await a.textContent('#list-count')).trim(), '');
    } else {
      assert.match(await a.innerText('#list-count'), /129.+128.+1 over/i);
    }
    await a.getByRole('button', { name: 'Agree and compare' }).click();
    assert.equal(await a.getAttribute('#incoming', 'aria-invalid'), 'true');
    assert.equal(await a.inputValue('#incoming'), draft);
    await a.fill('#incoming', limit);
    await counts(a, 128, 2);
    assert.notEqual(await a.getAttribute('#incoming', 'aria-invalid'), 'true');
    assert.equal((await a.textContent('#list-error')).trim(), '');
    assert.equal(writes(), 0);
  }
});

test('expiration clears draft, duplicate counts and line diagnostics', { timeout: 30000 }, async t => {
  const { a } = await openPair(t);
  await a.fill('#incoming', 'REVIEW-FIXTURE\u200b\nREVIEW-FIXTURE\u200b');
  await counts(a, 1, 1);
  assert.ok((await a.innerText('#list-warnings')).trim());
  await a.clock.fastForward(601000);
  await a.getByText(/This session expired/).waitFor();
  await cleared(a);
});

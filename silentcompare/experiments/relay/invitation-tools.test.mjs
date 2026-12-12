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

async function session(t) {
  let offset = 0;
  const server = createPreview(new URL('../../.preview/', import.meta.url), { now: () => Date.now() + offset });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const pages = [];
  const requests = [];
  const errors = [];
  t.after(async () => {
    await Promise.all(pages.map(page => page.close()));
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    assert.equal(errors.length, 0, 'Unexpected browser error or external request');
  });
  for (const width of [320, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 760 }, serviceWorkers: 'block' });
    pages.push(page);
    page.setDefaultTimeout(8000);
    await page.clock.install({ time: new Date(Date.now() + (width === 320 ? 30000 : -30000)) });
    page.on('pageerror', () => errors.push('script'));
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin || url.search || url.hash) {
        errors.push('unexpected request');
        return route.abort();
      }
      requests.push({ method: req.method(), path: url.pathname, body: req.postData() ?? '' });
      return route.continue();
    });
  }
  const [host, guest] = pages;
  await host.goto(origin + '/relay-session.html');
  await host.locator('#create').waitFor();
  assert.equal(await host.isVisible('#countdown'), false);
  assert.equal(await host.isVisible('#toggle-qr'), false);
  await host.click('#create');
  await host.locator('#outbound').waitFor();
  const link = await host.inputValue('#outbound');
  assert.ok(new URL(link).hash.length > 50);
  return {
    pages, host, guest, requests,
    async join() {
      await guest.goto(link);
      assert.equal(new URL(guest.url()).hash, '');
      assert.equal(await guest.isVisible('#countdown'), false);
      await guest.click('#join');
      await Promise.all(pages.map(page => page.locator('#verification-code').waitFor()));
      assert.ok((await host.textContent('#verification-code')) === (await guest.textContent('#verification-code')));
    },
    async advance(seconds) {
      offset += seconds * 1000;
      await host.clock.fastForward(seconds * 1000);
    },
  };
}

async function remaining(page) {
  await page.locator('#countdown').waitFor();
  const match = (await page.textContent('#countdown')).match(/\b(\d{1,2}):([0-5]\d)\b/);
  assert.ok(match, 'The timer must show minutes and seconds');
  return Number(match[1]) * 60 + Number(match[2]);
}

async function hiddenQR(page) {
  assert.equal(await page.isVisible('#invite-qr'), false);
  assert.equal(await page.getAttribute('#toggle-qr', 'aria-expanded'), 'false');
  assert.ok(await page.locator('#invite-qr').evaluate(canvas => canvas.width === 0 || canvas.height === 0));
}

async function showQR(page) {
  await page.click('#toggle-qr');
  await page.locator('#invite-qr').waitFor();
  assert.equal(await page.getAttribute('#toggle-qr', 'aria-expanded'), 'true');
  assert.ok(await page.locator('#invite-qr').evaluate(canvas => {
    const { width, height } = canvas;
    if (!width || width !== height || document.documentElement.scrollWidth > innerWidth) return false;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    let light = 0, dark = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 64 && data[i + 3] === 255) dark++;
      if (data[i] > 192 && data[i + 3] === 255) light++;
    }
    return light > width * height / 5 && dark > width * height / 5;
  }), 'The mobile canvas must be square, contain a code and fit the viewport');
}

test('QR sharing stays local, can be hidden, and clears automatically when a partner joins', { timeout: 30000 }, async t => {
  const { host, guest, requests, join } = await session(t);
  assert.equal(await host.isVisible('#invite-qr'), false);
  const start = requests.length;
  await showQR(host);
  await host.click('#toggle-qr');
  await hiddenQR(host);
  await showQR(host);
  assert.ok(requests.slice(start).every(r => r.method === 'GET' && r.path.endsWith('/response')));
  await join();
  await hiddenQR(host);
  assert.equal(await host.inputValue('#outbound'), '');
  for (const page of [host, guest]) {
    assert.equal(await page.isVisible('#toggle-qr'), false);
    assert.equal(await page.isVisible('#load-sample'), false);
  }
});

test('both samples respect drafts and consent and expose only the two shared activities', { timeout: 45000 }, async t => {
  const { pages, join, requests } = await session(t);
  await join();
  const samples = ['Mini golf\nKaraoke\nPizza', 'Pizza\nBowling\nKaraoke'];
  for (const [i, page] of pages.entries()) {
    await page.click('#codes-match');
    await page.locator('#load-sample').waitFor();
    await page.fill('#incoming', 'Demo draft');
    assert.ok(await page.isDisabled('#load-sample'));
    await page.locator('#load-sample').evaluate(button => button.click());
    assert.equal(await page.inputValue('#incoming'), 'Demo draft');
    await page.fill('#incoming', '');
    await page.click('#load-sample');
    assert.equal(await page.inputValue('#incoming'), samples[i]);
    assert.ok(await page.isDisabled('#load-sample'));
    assert.ok(await page.isVisible('#incoming'));
  }
  assert.equal(requests.some(r => r.method === 'PUT'), false);
  for (const page of pages) await page.getByRole('button', { name: 'Agree and compare' }).click();
  for (const page of pages) {
    await page.locator('#result').waitFor({ timeout: 20000 });
    assert.deepEqual((await page.locator('#matches li').allTextContents()).sort(), ['Karaoke', 'Pizza']);
    assert.ok(await remaining(page) > 0);
    assert.equal(await page.inputValue('#incoming'), '');
    assert.deepEqual(await page.evaluate(async () => [
      localStorage.length, sessionStorage.length, (await indexedDB.databases()).length,
      (await caches.keys()).length, document.cookie.length,
    ]), [0, 0, 0, 0, 0]);
  }
  assert.ok(requests.every(r => !/Mini golf|Karaoke|Pizza|Bowling|Demo draft/.test(r.path + r.body)));
});

test('a late join inherits the original deadline despite opposite device clock offsets', { timeout: 30000 }, async t => {
  const { host, guest, join, advance } = await session(t);
  const initial = await remaining(host);
  assert.ok(initial > 590 && initial <= 600);
  await advance(180);
  await join();
  const left = await remaining(host), right = await remaining(guest);
  assert.ok(left > 405 && left <= 420 && Math.abs(left - right) <= 2);
  await guest.click('#codes-match');
  await guest.click('#load-sample');
  await guest.clock.fastForward(421000);
  await guest.getByText(/This session expired/).waitFor();
  assert.equal(await guest.isVisible('#countdown'), false);
  assert.equal(await guest.inputValue('#incoming'), '');
  assert.equal(await guest.isVisible('#load-sample'), false);
});

test('expiry while the QR code is on screen clears the canvas, invitation and timer', { timeout: 25000 }, async t => {
  const { host, advance } = await session(t);
  await showQR(host);
  await advance(550);
  assert.ok(await remaining(host) <= 50);
  assert.ok(await host.locator('#session-time').evaluate(el => el.classList.contains('soon')));
  await advance(51);
  await host.getByText(/This session expired/).waitFor();
  await hiddenQR(host);
  assert.equal(await host.inputValue('#outbound'), '');
  assert.equal(await host.isVisible('#countdown'), false);
});

test('an unavailable canvas does not block sharing the link and joining normally', { timeout: 25000 }, async t => {
  const { host, join } = await session(t);
  const invitation = await host.inputValue('#outbound');
  await host.locator('#invite-qr').evaluate(canvas => { canvas.getContext = () => null; });
  await host.click('#toggle-qr');
  await host.getByText(/QR code unavailable/).waitFor();
  await hiddenQR(host);
  assert.ok(await host.isEnabled('#copy-invite'));
  assert.ok((await host.inputValue('#outbound')) === invitation);
  await join();
});

test('ending an invitation clears its QR code and timer and cancels the session', { timeout: 25000 }, async t => {
  const { host } = await session(t);
  await showQR(host);
  const cancelled = host.waitForRequest(req => req.method() === 'DELETE' && req.url().includes('/relay/'));
  await host.click('#end');
  await cancelled;
  await host.locator('#create').waitFor();
  assert.equal(await host.isVisible('#countdown'), false);
  assert.equal(await host.isVisible('#invite-qr'), false);
  assert.equal(await host.inputValue('#outbound'), '');
});

test('an invitation opened in an idle tab is scrubbed and waits for an explicit join', { timeout: 25000 }, async t => {
  const { host, guest, requests } = await session(t);
  const invitation = await host.inputValue('#outbound');
  const base = new URL(invitation);
  base.hash = '';
  await guest.goto(base.href);
  await guest.locator('#create').waitFor();
  // Changing only a fragment does not start the page scripts again.
  await guest.evaluate(link => { location.href = link; }, invitation);
  await guest.locator('#join').waitFor();
  assert.ok(guest.url() === base.href);
  assert.ok(await guest.isHidden('#create'));
  await guest.locator('.skip').focus();
  await guest.keyboard.press('Enter');
  assert.ok(await guest.isVisible('#join'));
  assert.equal(requests.filter(r => r.path.endsWith('/join')).length, 0);
  await guest.click('#join');
  await Promise.all([host, guest].map(page => page.locator('#verification-code').waitFor()));
  assert.ok((await host.textContent('#verification-code')) === (await guest.textContent('#verification-code')));
  assert.equal(requests.filter(r => r.path.endsWith('/join')).length, 1);
});

test('fragment changes neither expose an invitation nor replace an active draft', { timeout: 25000 }, async t => {
  const { host, join, requests } = await session(t);
  const link = await host.inputValue('#outbound');
  await join();
  await host.click('#codes-match');
  await host.fill('#incoming', 'SYNTHETIC-DRAFT');
  const before = requests.length;
  await host.evaluate(url => { location.href = url; }, link);
  await host.waitForFunction(() => !location.hash);
  assert.equal(await host.inputValue('#incoming'), 'SYNTHETIC-DRAFT');
  assert.ok(await host.isHidden('#begin'));
  assert.equal(requests.length, before);
  await host.click('#end');
  await host.locator('#create').waitFor();
  assert.equal(await host.inputValue('#incoming'), '');
  assert.ok(await host.isHidden('#join'));
});

test('a late receipt clears an expired result before suspended timers resume', { timeout: 30000 }, async t => {
  const { host, guest, join } = await session(t);
  await join();
  let late = false;
  await host.route('**/relay/*/done', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    // The device slept during this request. Move only wall time forward,
    // leaving countdown and focus handlers paused until the response arrives.
    const now = await host.evaluate(() => Date.now());
    await host.clock.pauseAt(new Date(now + 500));
    await host.clock.setSystemTime(new Date(now + 601000));
    late = true;
    await route.fulfill({ json: { confirmed: true } });
  });
  for (const page of [host, guest]) {
    await page.click('#codes-match');
    await page.click('#load-sample');
    await page.getByRole('button', { name: 'Agree and compare' }).click();
  }
  await host.getByText(/This session expired/).waitFor({ timeout: 15000 });
  assert.ok(late);
  assert.equal(await host.locator('#matches li').count(), 0);
  assert.equal(await host.textContent('#receipt-status'), '');
  assert.ok(await host.isHidden('#result'));
});

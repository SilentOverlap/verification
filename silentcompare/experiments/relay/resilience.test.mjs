import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { chromium, devices } from 'playwright';
import { createPreview } from '../../scripts/serve-preview.mjs';

const fixture = { shared: 'TRIAL-FICTION-PEAR', host: 'TRIAL-FICTION-APPLE', guest: 'TRIAL-FICTION-PLUM' };
const preview = new URL('../../.preview/', import.meta.url);
let browser;

before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function listen(options, port = 0) {
  const server = createPreview(preview, options);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function close(server) {
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

async function trial(run) {
  let offset = 0;
  const options = { now: () => Date.now() + offset };
  let server = await listen(options);
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(devices['Pixel 7']),
  ]);
  try {
    await run({
      origin,
      async pair(clockOffsets, alterGuest = false) {
        const [host, guest] = await Promise.all(contexts.map(context => context.newPage()));
        if (alterGuest) {
          await guest.route('**/relay-session.js', async route => {
            const response = await route.fetch();
            const source = await response.text();
            const marker = /return seal\("reply", (\w+)\);/;
            assert.match(source, marker);
            await route.fulfill({response, body:source.replace(marker,
              '$1.points.reverse(); return seal("reply", $1);')});
          });
        }
        const traffic = [];
        const consoleLines = [];
        for (const [index, page] of [host, guest].entries()) {
          page.setDefaultTimeout(8000);
          if (clockOffsets) await page.clock.install({ time: new Date(Date.now() + clockOffsets[index]) });
          page.on('console', message => consoleLines.push(message.text()));
          page.on('request', request => {
            if (request.url().includes('/relay/')) traffic.push(request);
          });
        }
        await host.goto(origin + '/relay-session.html');
        await host.getByRole('button', { name: 'Create invitation' }).click();
        const invitation = await host.getByRole('textbox', { name: 'Invitation link for your partner' }).inputValue();
        await guest.goto(invitation);
        assert.equal(new URL(guest.url()).hash, '');
        await guest.getByRole('button', { name: 'Join session' }).click();
        const codes = await Promise.all([host, guest].map(async page => {
          const code = page.locator('#verification-code');
          await code.waitFor();
          return code.textContent();
        }));
        assert.equal(codes[0] === codes[1], true);
        for (const page of [host, guest]) {
          await page.getByRole('button', { name: 'Codes match', exact: true }).click();
        }
        for (const page of [host, guest]) {
          await page.getByRole('textbox', { name: 'Your fictional list', exact: false }).waitFor();
        }
        return { host, guest, traffic, consoleLines };
      },
      expire() { offset = 601_000; },
      async restart() {
        await close(server);
        server = await listen(options, port);
      },
      async mailbox(request) {
        const url = new URL(request.url());
        const headers = { Authorization: await request.headerValue('authorization') };
        return fetch(url, { headers });
      },
    });
  } finally {
    try {
      await Promise.all(contexts.map(context => context.close()));
    } finally {
      await close(server);
    }
  }
}

async function enter(page, text) {
  await page.getByRole('textbox', { name: 'Your fictional list', exact: false }).fill(text);
  await page.getByRole('button', { name: 'Agree and compare' }).click();
}

function accepted(page, stage) {
  return page.waitForResponse(response => response.url().endsWith('/' + stage) &&
    response.request().method() === 'PUT' && response.status() === 204);
}

async function shared(page) {
  await page.getByRole('listitem').waitFor();
  assert.deepEqual(await page.getByRole('listitem').allTextContents(), [fixture.shared]);
}

function partnerConfirmed(page) {
  return page.getByText('Your partner’s browser confirmed receipt.', { exact: true }).waitFor();
}

async function stopped(page, text = /ended or could not continue/) {
  await page.getByText(text).waitFor();
  assert.equal(await page.locator('#result').isVisible(), false);
  assert.equal(await page.locator('#incoming').inputValue(), '');
}

test('ending a session while the comparison worker is busy prevents later submission', { timeout: 25_000 }, async () => {
  await trial(async ({ pair }) => {
    const { host, guest, traffic } = await pair();
    await host.route('**/psi-worker.js', route => route.fulfill({
      contentType: 'text/javascript',
      body: 'self.onmessage = () => { self.postMessage = () => {}; };',
    }));
    const started = host.waitForEvent('worker');
    await enter(host, fixture.shared);
    await enter(guest, fixture.shared);
    const worker = await started;
    const closed = once(worker, 'close');
    await host.locator('#end').click();
    await closed;
    await host.locator('#create').waitFor();
    assert.equal(await host.locator('#incoming').inputValue(), '');
    assert.equal(await host.locator('#result').isVisible(), false);
    assert.equal(traffic.some(r => r.frame().page() === host && r.method() === 'PUT' && r.url().endsWith('/offer')), false);
  });
});

test('reordered reply sealed by a dishonest guest never releases host results', { timeout: 25_000 }, async () => {
  await trial(async ({ pair }) => {
    const { host, guest, traffic } = await pair(undefined, true);
    await enter(host, fixture.host + '\n' + fixture.shared);
    await enter(guest, fixture.shared);
    await stopped(host, /could not verify the reply/);
    assert.equal(await host.locator('#matches li').count(), 0);
    assert.equal(traffic.filter(r => r.method() === 'PUT' && r.url().endsWith('/reply')).length, 2);
    assert.equal(traffic.some(r => r.frame().page() === host && r.url().endsWith('/done')), false);
  });
});

const limited = { status: 429, headers: { 'Retry-After': '1' } };

test('rate limit delays reads and identical writes, then both browsers finish', { timeout: 25_000 }, async () => {
  await trial(async ({ pair }) => {
    const { host, guest } = await pair();
    const times = { GET: [], PUT: [] };
    const bodies = [];
    await guest.route('**/relay/*/consent', route => {
      const request = route.request();
      const method = request.method();
      if (method === 'PUT') bodies.push(request.postData());
      times[method].push(performance.now());
      return times[method].length === 1 ? route.fulfill(limited) : route.continue();
    });
    await enter(host, fixture.shared);
    await enter(guest, fixture.shared);
    await guest.getByText(/Waiting to retry/).waitFor();
    await Promise.all([shared(host), shared(guest), partnerConfirmed(host), partnerConfirmed(guest)]);
    for (const attempts of Object.values(times)) {
      assert.ok(attempts[1] - attempts[0] >= 950);
    }
    assert.equal(bodies.length, 2);
    assert.ok(bodies[0] === bodies[1]);
  });
});

test('rate limit retries stop after three attempts and clear the session', { timeout: 20_000 }, async () => {
  await trial(async ({ pair }) => {
    const { guest } = await pair();
    let writes = 0;
    await guest.route('**/relay/*/consent', route => {
      writes++;
      return route.fulfill(limited);
    });
    await enter(guest, fixture.shared);
    await stopped(guest, /Wait a minute/);
    assert.equal(writes, 3);
  });
});

test('rate limit wait ends on expiration without a late retry', { timeout: 20_000 }, async () => {
  await trial(async ({ pair }) => {
    const { guest } = await pair([0, 0]);
    let writes = 0;
    await guest.route('**/relay/*/consent', route => {
      writes++;
      return route.fulfill({ status: 429, headers: { 'Retry-After': '10' } });
    });
    await enter(guest, fixture.shared);
    await guest.getByText(/Waiting to retry/).waitFor();
    await guest.clock.fastForward(601_000);
    await stopped(guest, /This session expired/);
    assert.equal(writes, 1);
  });
});

test('rate limit never replays an invitation POST', { timeout: 15_000 }, async () => {
  await trial(async ({ origin }) => {
    const page = await browser.newPage();
    try {
      let posts = 0;
      await page.route('**/relay/*', route => {
        if (route.request().method() === 'POST') posts++;
        return route.fulfill(limited);
      });
      await page.goto(origin + '/relay-session.html');
      await page.click('#create');
      await stopped(page, /Wait a minute/);
      assert.equal(posts, 1);
    } finally { await page.close(); }
  });
});

test('transient loss of a final write acknowledgment and reply recovers without repeating the comparison', { timeout: 25_000 }, async () => {
  await trial(async ({ pair, mailbox }) => {
    const { host, guest, traffic } = await pair();
    let lostWrite = false;
    let lostRead = false;
    await guest.route('**/relay/*/reply', async route => {
      if (route.request().method() === 'PUT' && !lostWrite) {
        lostWrite = true;
        const result = await route.fetch();
        assert.equal(result.status(), 204);
        await result.dispose();
        await route.abort('failed');
      } else if (route.request().method() === 'GET' && !lostRead) {
        lostRead = true;
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });
    const completed = Promise.all([accepted(host, 'done'), accepted(guest, 'done')]);
    await enter(host, fixture.host + '\n' + fixture.shared);
    await enter(guest, fixture.guest + '\n' + fixture.shared);
    await Promise.all([shared(host), shared(guest), completed, partnerConfirmed(host), partnerConfirmed(guest)]);
    assert.equal(lostWrite && lostRead, true);
    const writes = traffic.filter(request => request.url().endsWith('/reply') &&
      request.method() === 'PUT' && request.frame().page() === guest);
    assert.equal(writes.length, 2);
    assert.equal(writes[0].postData() === writes[1].postData(), true);
    assert.equal((await mailbox(writes[0])).status, 404);
  });
});

for (const offline of [false,true]) test('sustained final delivery loss can leave one result visible, cleanup by ' + (offline ? 'expiry' : 'cancellation'), { timeout: 25_000 }, async () => {
  await trial(async ({ pair, expire, mailbox }) => {
    const { host, guest, traffic } = await pair([0, 0]);
    const cancelling = guest.waitForRequest(r=>r.method()==='DELETE');
    if (offline) await guest.route('**/relay/*', route=>route.request().method()==='DELETE' ? route.abort('failed') : route.continue());
    const hostComplete = accepted(host, 'done');
    await guest.route('**/relay/*/reply', async route => {
      if (route.request().method() === 'GET') {
        await hostComplete;
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });
    await enter(host, fixture.host + '\n' + fixture.shared);
    await enter(guest, fixture.guest + '\n' + fixture.shared);
    await shared(host);
    await stopped(guest);
    const cancellation=await (await cancelling).response();
    assert.equal(cancellation?.status(),offline ? undefined : 204);
    await host.clock.fastForward(31_000);
    await host.getByText('Partner receipt could not be confirmed.', { exact: false }).waitFor();
    await shared(host);
    assert.equal(await host.getByText('Your partner’s browser confirmed receipt.', { exact: true }).count(), 0);

    const guestFetches = traffic.filter(request =>
      request.url().endsWith('/reply') && request.method() === 'GET' && request.frame().page() === guest,
    );
    assert.equal(guestFetches.length, 3);
    const [guestFetch] = guestFetches;
    const pending = await mailbox(guestFetch);
    assert.equal(pending.status, offline ? 200 : 404);
    await pending.arrayBuffer();
    expire();
    assert.equal((await mailbox(guestFetch)).status, 404);
  });
});

test('invalid lists can be corrected in the same session and the distinct-item limit is usable', { timeout: 30_000 }, async () => {
  await trial(async ({ pair }) => {
    const { host, guest, traffic } = await pair();
    const input = host.locator('#incoming');
    const allowed = [fixture.shared, ...Array.from({ length: 127 }, (_, index) => 'FICTION-' + index)];
    const tooMany = [...allowed, 'FICTION-EXTRA'].join('\n');
    await enter(host, tooMany);
    await host.getByText('Enter no more than 128 distinct items.', { exact: true }).waitFor();
    assert.equal(await input.inputValue() === tooMany, true);
    await enter(host, 'x'.repeat(16_385));
    await host.getByText('This list is too long.', { exact: false }).waitFor();
    assert.equal((await input.inputValue()).length, 16_385);
    assert.equal(await input.getAttribute('aria-invalid'), 'true');
    assert.ok(!traffic.some(request => request.method() === 'PUT' && request.url().endsWith('/offer')));

    await enter(host, [...allowed, ' ' + fixture.shared + ' ', ''].join('\n'));
    await enter(guest, fixture.shared + '\n' + fixture.shared.toLowerCase());
    await Promise.all([shared(host), shared(guest), partnerConfirmed(host), partnerConfirmed(guest)]);
    assert.equal(await input.getAttribute('aria-invalid'), null);
  });
});

test('relay restart after one offer rejects stale traffic and a fresh invitation succeeds', { timeout: 25_000 }, async () => {
  await trial(async ({ pair, restart, mailbox }) => {
    const { host, guest } = await pair();
    const hostOffer = accepted(host, 'offer');
    let resumeGuest;
    const guestMaySend = new Promise(resolve => { resumeGuest = resolve; });
    await guest.route('**/relay/*/offer', async route => {
      if (route.request().method() === 'PUT') await guestMaySend;
      await route.continue();
    });
    let request;
    try {
      await enter(host, fixture.host + '\n' + fixture.shared);
      await enter(guest, fixture.guest + '\n' + fixture.shared);
      request = (await hostOffer).request();
      await restart();
    } finally {
      resumeGuest();
    }
    assert.equal((await mailbox(request)).status, 404);
    await Promise.all([stopped(host), stopped(guest)]);
    const fresh = await pair();
    await enter(fresh.host, fixture.shared);
    await enter(fresh.guest, fixture.shared);
    await Promise.all([shared(fresh.host), shared(fresh.guest)]);
  });
});

test('copy requires a click, blocked clipboard selects the link, and redirects cannot forward credentials', { timeout: 25_000 }, async () => {
  await trial(async ({ origin }) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    try {
      await page.addInitScript(() => {
        window.copies = [];
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
          if (window.copies.length) throw Error('Denied');
          window.copies.push(text);
        }}});
      });
      await page.context().addCookies([{name:'test',value:'fictional',url:origin}]);
      let sentCookie=false, forwarded=false;
      await page.route('**/relay/**',async route=>{
        if(await route.request().headerValue('cookie')) sentCookie=true;
        return route.continue();
      });
      await page.goto(origin+'/relay-session.html');
      for(const key of ['autocorrect','autocapitalize','autocomplete'])
        assert.equal(await page.getAttribute('#incoming',key),'off');
      await page.click('#create');
      await page.locator('#outbound').waitFor();
      assert.equal(await page.evaluate(()=>window.copies.length),0);
      await page.click('#copy-invite');
      assert.ok(await page.evaluate(()=>window.copies.length===1 && window.copies[0]===document.querySelector('#outbound').value));
      await page.click('#copy-invite');
      await page.getByText('Copy the selected link manually.').waitFor();
      assert.ok(await page.locator('#outbound').evaluate(el=>el.selectionStart===0 && el.selectionEnd===el.value.length));
      await page.route('**/unexpected',route=>{forwarded=true;return route.fulfill({status:204});});
      await page.route('**/relay/*/response',route=>route.fulfill({status:307,headers:{location:origin+'/unexpected'}}));
      await stopped(page);
      assert.equal(sentCookie,false);
      assert.equal(forwarded,false);
    } finally { await page.close(); }
  });
});

test('invitations exclude query strings and reject malformed fragments without contacting the relay', { timeout: 25_000 }, async () => {
  await trial(async ({ origin }) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const base = origin + '/relay-session.html';
    try {
      await page.goto(base + '?fictional=tracking#main');
      await page.locator('#create').click();
      await page.locator('#outbound').waitFor();
      const url = new URL(await page.inputValue('#outbound'));
      assert.equal(url.search, '');
      assert.equal(url.origin + url.pathname, base);
      const pair = JSON.parse(decodeURIComponent(url.hash.slice(1)));
      await page.locator('#end').click();
      await page.locator('#create').waitFor();
      const attempts = [];
      page.on('request', r => { if (r.url().includes('/relay/')) attempts.push(r.method()); });
      for (const bad of [
        { ...pair, access: 'bad' }, { ...pair, access: 'z'.repeat(64) }, { ...pair, extra: true },
        { ...pair, invitation: { ...pair.invitation, extra: true } },
        { ...pair, access: 'a'.repeat(3000) },
      ]) {
        await page.goto(base + '?fictional=tracking#' + encodeURIComponent(JSON.stringify(bad)));
        await page.locator('#join').click();
        await stopped(page);
        assert.ok(page.url() === base);
      }
      assert.deepEqual(attempts, []);
    } finally {
      await page.close();
    }
  });
});

test('resume clears results and drafts when wall time advances while timers are frozen', { timeout: 25_000 }, async () => {
  await trial(async ({ pair }) => {
    const { host, guest } = await pair([30_000, -30_000]);
    await enter(host, fixture.shared);
    await enter(guest, fixture.shared);
    await Promise.all([shared(host), shared(guest), partnerConfirmed(host), partnerConfirmed(guest)]);
    for (const [page, event] of [[host, 'focus'], [guest, 'visibilitychange']]) {
      await page.clock.setSystemTime(new Date(await page.evaluate(() => Date.now()) + 601_000));
      await page.evaluate(name => (name === 'focus' ? window : document).dispatchEvent(new Event(name)), event);
      await stopped(page, /This session expired/);
      assert.equal(await page.locator('#matches li').count(), 0);
    }
    const draft = (await pair([0, 0])).host;
    await draft.fill('#incoming', fixture.host);
    await draft.clock.setSystemTime(new Date(await draft.evaluate(() => Date.now()) + 601_000));
    await draft.evaluate(() => document.dispatchEvent(new Event('resume')));
    await stopped(draft, /This session expired/);
  });
});

test('expiration during a simulated mobile pause clears the browser and relay session', { timeout: 25_000 }, async () => {
  await trial(async ({ pair, expire, mailbox }) => {
    const { host, guest, traffic } = await pair([30_000, -30_000]);
    await guest.locator('#incoming').fill(fixture.guest);
    const authenticated = traffic.find(request => request.url().endsWith('/response') && request.method() === 'GET');
    assert.ok(authenticated);
    const active = await mailbox(authenticated);
    assert.equal(active.status, 200);
    await active.arrayBuffer();
    expire();
    await Promise.all([host.clock.fastForward(601_000), guest.clock.fastForward(601_000)]);
    await Promise.all([stopped(host, /This session expired/), stopped(guest, /This session expired/)]);
    assert.equal((await mailbox(authenticated)).status, 404);
  });
});

test('opposite device clock offsets do not change pairing or matching', { timeout: 25_000 }, async () => {
  await trial(async ({ pair }) => {
    for (const offsets of [[30_000, -30_000], [-30_000, 30_000]]) {
      const { host, guest } = await pair(offsets);
      await enter(host, fixture.shared);
      await enter(guest, fixture.shared);
      await Promise.all([shared(host), shared(guest)]);
    }
  });
});

test('comparison traffic excludes fixture plaintext, hides offer length differences, and clears the mailbox', { timeout: 25_000 }, async () => {
  await trial(async ({ pair, mailbox }) => {
    const { host, guest, traffic, consoleLines } = await pair();
    const completed = Promise.all([accepted(host, 'done'), accepted(guest, 'done')]);
    await enter(host, fixture.shared);
    await enter(guest, fixture.guest + '\n' + fixture.shared);
    await Promise.all([shared(host), shared(guest), completed]);
    const offers = traffic.filter(request => request.method() === 'PUT' && request.url().endsWith('/offer'));
    assert.equal(offers.length, 2);
    const shortOffer = offers.find(request => request.frame().page() === host).postDataJSON();
    const longOffer = offers.find(request => request.frame().page() === guest).postDataJSON();
    assert.equal(longOffer.data.length, shortOffer.data.length);

    const visibleTraffic = traffic.map(request => request.url() + ' ' + request.postData());
    const observations = visibleTraffic.concat(consoleLines).join('\n');
    assert.ok(Object.values(fixture).every(value => !observations.includes(value)));
    const credentials = await Promise.all(traffic.map(request => request.headerValue('authorization')));
    assert.ok(credentials.filter(Boolean).every(value => !observations.includes(value.slice('Bearer '.length))));
    assert.equal((await mailbox(offers[0])).status, 404);
    for (const page of [host, guest]) {
      const footprint = await page.evaluate(async () => [
        localStorage.length, sessionStorage.length, (await indexedDB.databases()).length,
        (await caches.keys()).length, document.cookie.length,
      ]);
      assert.deepEqual(footprint, [0, 0, 0, 0, 0]);
    }
  });
});

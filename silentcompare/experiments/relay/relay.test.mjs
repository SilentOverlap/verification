import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get } from 'node:http';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createPreview } from '../../scripts/serve-preview.mjs';

let server;
let url;
const clock = { offset: 0 };
const now = () => Date.now() + clock.offset;

before(async () => {
  server = createPreview(new URL('../../.preview/', import.meta.url), { now });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (!server) return;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

const protocol = 'silentcompare-session-v3';
const envelope = (stage, value = 'a') => ({ version: protocol, stage, iv: value.repeat(24), data: value.repeat(32) });

async function call(id, method, stage = '', authorization, body) {
  return fetch(url + '/relay/' + id + stage, {
    method,
    headers: {
      ...(authorization && { Authorization: 'Bearer ' + authorization }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function register(id) {
  const result = await call(id, 'POST', '', undefined, {});
  assert.equal(result.status, 201);
  const registration = await result.json();
  assert.equal(registration.expires - registration.time, 600_000);
  return registration;
}

test('relay guards joins and routes immutable ciphertext until both browsers acknowledge', async () => {
  const id = '1'.repeat(32);
  const unexpectedHost = await new Promise((resolve, reject) => {
    get(url + '/relay/' + id, { headers: { Host: 'unexpected.example' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(unexpectedHost, 421);
  const wrongOrigin = await fetch(url + '/relay/' + id, { headers: { Origin: 'https://unexpected.example' } });
  assert.equal(wrongOrigin.status, 403);
  const { host, invite, expires } = await register(id);
  const join = { version: protocol, session: id, joinKey: 'a'.repeat(130) };
  assert.equal((await call(id, 'POST', '/join', host, { ...join, expires })).status, 404);
  assert.equal((await call(id, 'POST', '/join', invite, { ...join, expires: expires + 1 })).status, 400);
  const claims = await Promise.all([call(id, 'POST', '/join', invite, { ...join, expires }),
    call(id, 'POST', '/join', invite, { ...join, expires })]);
  assert.deepEqual(claims.map(response => response.status).sort(), [201, 404]);
  const admitted = await claims.find(response => response.status === 201).json();
  assert.equal(admitted.expires, expires);
  assert.ok(admitted.time < expires);
  const { guest } = admitted;
  assert.deepEqual(await (await call(id, 'GET', '/response', host)).json(), join);
  assert.equal((await call(id, 'GET', '/response', guest)).status, 405);
  assert.equal((await call(id, 'GET', '/consent', invite)).status, 404);
  assert.equal((await call(id, 'GET', '/done', guest)).status, 409);
  assert.equal((await call(id, 'PUT', '/done', guest, {})).status, 409);
  assert.equal((await call(id, 'PUT', '/offer', host, envelope('offer'))).status, 409);
  assert.equal((await call(id, 'PUT', '/consent', host, { ...envelope('consent'), plaintext: 'SAMPLE' })).status, 400);
  assert.equal((await call(id, 'GET', '/consent', guest)).status, 204);

  for (const stage of ['consent', 'offer', 'reply']) {
    const path = '/' + stage;
    const sent = envelope(stage, 'a');
    const returned = envelope(stage, 'b');
    assert.equal((await call(id, 'PUT', path, host, sent)).status, 204);
    assert.equal((await call(id, 'PUT', path, host, sent)).status, 204);
    assert.equal((await call(id, 'PUT', path, host, returned)).status, 409);
    if (stage === 'reply') {
      assert.equal((await call(id, 'GET', path, guest)).status, 204);
    } else {
      assert.deepEqual(await (await call(id, 'GET', path, guest)).json(), sent);
    }
    assert.equal((await call(id, 'GET', path, host)).status, 204);
    assert.equal((await call(id, 'PUT', path, guest, returned)).status, 204);
    if (stage === 'reply') {
      assert.equal((await call(id, 'PUT', '/done', guest, {})).status, 409);
      assert.deepEqual(await (await call(id, 'GET', path, guest)).json(), sent);
    }
    assert.deepEqual(await (await call(id, 'GET', path, host)).json(), returned);
  }
  assert.equal((await call(id, 'PUT', '/done', host, {})).status, 204);
  assert.equal((await call(id, 'GET', '/done', host)).status, 204);
  assert.equal((await call(id, 'DELETE', '', host)).status, 409);
  assert.equal((await call(id, 'GET', '/reply', guest)).status, 200);
  assert.equal((await call(id, 'PUT', '/done', guest, {})).status, 204);
  assert.equal((await call(id, 'GET', '/reply', host)).status, 404);
  assert.equal((await call(id, 'GET', '/done', invite)).status, 404);
  for (const authorization of [host, guest]) {
    assert.deepEqual(await (await call(id, 'GET', '/done', authorization)).json(), { confirmed: true });
  }
  assert.equal((await call(id, 'PUT', '/done', guest, {})).status, 204);
  clock.offset += 30_001;
  assert.equal((await call(id, 'GET', '/done', host)).status, 404);
});

test('relay expires sessions and allows explicit cancellation', async () => {
  const id = '2'.repeat(32);
  assert.equal((await call(id, 'POST', '', undefined, { expires: now() + 1_000 })).status, 400);
  const { host, invite, expires } = await register(id);
  clock.offset += 600_000;
  assert.equal((await call(id, 'GET', '/response', host)).status, 404);
  assert.equal((await call(id, 'POST', '/join', invite, {
    version: protocol, session: id, joinKey: 'a'.repeat(130), expires,
  })).status, 404);

  const cancelled = '3'.repeat(32);
  const other = await register(cancelled);
  assert.equal((await call(cancelled, 'DELETE', '', other.host)).status, 204);
  assert.equal((await call(cancelled, 'GET', '/response', other.host)).status, 404);
});

test('the preview delivers consent and matches automatically in isolated browsers', { timeout: 15_000 }, async () => {
  clock.offset = 0;
  const browser = await chromium.launch();
  try {
    const [hostContext, guestContext] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [host, guest] = await Promise.all([hostContext.newPage(), guestContext.newPage()]);
    const relayWrites = [];
    const acknowledgments = [];
    for (const page of [host, guest]) {
      page.on('request', request => {
        if (request.method() === 'PUT') relayWrites.push(request.postDataJSON());
      });
      page.on('response', response => {
        if (response.url().endsWith('/done') && response.request().method() === 'PUT') {
          acknowledgments.push(response.status());
        }
      });
    }
    await host.goto(url + '/relay-session.html');
    const home = host.getByRole('link', { name: 'SilentOverlap home', exact: true });
    assert.equal(await home.getAttribute('href'), 'http://127.0.0.1:8787/');
    assert.equal(await home.getAttribute('href'), 'http://127.0.0.1:8787/');
    await host.getByRole('button', { name: 'Create invitation' }).click();
    const invitation = await host.getByRole('textbox', { name: 'Invitation link for your partner' }).inputValue();
    const sharedLink = new URL(invitation);
    assert.equal(sharedLink.search, '');
    const pairing = JSON.parse(decodeURIComponent(sharedLink.hash.slice(1)));
    assert.deepEqual(Object.keys(pairing).sort(), ['access', 'invitation']);
    assert.deepEqual(Object.keys(pairing.invitation).sort(), ['expires', 'hostKey', 'session', 'version']);
    assert.equal(typeof pairing.access === 'string' && pairing.access.length === 64, true);
    await guest.goto(invitation);
    assert.equal(new URL(guest.url()).hash, '');
    await guest.getByRole('button', { name: 'Join session' }).click();

    await host.locator('#verification-code').waitFor();
    await guest.locator('#verification-code').waitFor();
    const code = await host.locator('#verification-code').textContent();
    assert.equal(code, await guest.locator('#verification-code').textContent());
    for (const page of [host, guest]) {
      assert.equal(await page.getByRole('textbox', { name: 'Your fictional list' }).count(), 0);
      assert.equal(await page.locator('#verification input').count(), 0);
      assert.equal(await page.getByText('Confirm only if every group matches.', { exact: true }).isVisible(), true);
      assert.equal(await page.getByRole('button', { name: 'Codes match', exact: true }).getAttribute('aria-describedby'), 'code-help');
    }
    await host.getByRole('button', { name: 'Codes match', exact: true }).click();
    await host.getByRole('textbox', { name: 'Your fictional list' }).fill('SAMPLE-LOCAL-ONE\nSAMPLE-SHARED');
    const hostConsented = host.waitForResponse(response => response.url().endsWith('/consent') &&
      response.request().method() === 'PUT' && response.status() === 204);
    await host.getByRole('button', { name: 'Agree and compare' }).click();
    await hostConsented;
    assert.equal(await host.getByRole('textbox', { name: 'Your fictional list' }).count(), 0);
    assert.equal(relayWrites.some(packet => packet.stage === 'offer'), false);
    assert.equal(relayWrites.length, 1);
    assert.equal(relayWrites[0].stage, 'consent');
    assert.doesNotMatch(JSON.stringify(relayWrites), /SAMPLE|points/);
    assert.equal(await guest.getByRole('textbox', { name: 'Your fictional list' }).count(), 0);
    await guest.getByRole('button', { name: 'Codes match', exact: true }).click();
    await guest.getByRole('textbox', { name: 'Your fictional list' }).fill('SAMPLE-LOCAL-TWO\nSAMPLE-SHARED');
    await guest.getByRole('button', { name: 'Agree and compare' }).click();
    for (const page of [host, guest]) {
      await page.getByRole('listitem').waitFor();
      assert.deepEqual(await page.getByRole('listitem').allTextContents(), ['SAMPLE-SHARED']);
    }
    assert.equal(relayWrites.filter(packet => packet.stage === 'offer').length, 2);
    assert.equal(relayWrites.filter(packet => packet.stage === 'reply').length, 2);
    assert.doesNotMatch(JSON.stringify(relayWrites), /SAMPLE|points/);
    await host.waitForFunction(() => document.querySelector('#status').textContent === 'Comparison complete.');
    await Promise.all([host, guest].map(page =>
      page.getByText('Your partner’s browser confirmed receipt.', { exact: true }).waitFor(),
    ));
    assert.deepEqual(acknowledgments, [204, 204]);
  } finally {
    await browser.close();
  }
});

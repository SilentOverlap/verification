test('one and 128 items produce equal encrypted lengths and correct results', async () => {
  const session = await pair();
  verify(session);
  const { initiator: a, joiner: b } = session;
  const ac = await a.consent();
  const bc = await b.consent();
  await a.receiveConsent(bc);
  await b.receiveConsent(ac);
  const left = await a.offer('ITEM-42');
  const right = await b.offer(Array.from({ length: 128 }, (_, i) => 'ITEM-' + i).join('\n'));
  const ar = await a.reply(right);
  const br = await b.reply(left);
  for (const packet of [left, right, ar, br]) assert.equal(packet.data.length, 18464);
  assert.deepEqual(await a.finish(br), ['ITEM-42']);
  assert.deepEqual(await b.finish(ar), ['ITEM-42']);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inviteHost, joinInvite } from './session.mjs';

async function pair() {
  const host = await inviteHost();
  const { response, participant: joiner } = await joinInvite(host.invitation);
  const initiator = await host.accept(response);
  return { host, response, initiator, joiner };
}

function verify({ initiator, joiner }) {
  assert.equal(initiator.code, joiner.code);
  initiator.confirm(joiner.code);
  joiner.confirm(initiator.code);
}

test('host accepts only one response and code mismatch closes the session', async () => {
  const session = await pair();
  await assert.rejects(session.host.accept(session.response), /already used/);
  const other = await pair();
  assert.throws(() => session.initiator.confirm(other.joiner.code), /verification failed/);
  await assert.rejects(session.initiator.consent(), /closed/);
});

test('requires both local and peer consent before generating an offer', async () => {
  let session = await pair();
  verify(session);
  await session.initiator.consent();
  await assert.rejects(session.initiator.offer('FICTION-1'), /Both participants must consent/);

  session = await pair();
  verify(session);
  await session.initiator.receiveConsent(await session.joiner.consent());
  await assert.rejects(session.initiator.offer('FICTION-1'), /Both participants must consent/);
});

test('rejects altered, reflected, cross-session and replayed consent', async () => {
  for (const modify of [
    (packet, own) => own,
    packet => ({ ...packet, data: (packet.data.startsWith('0') ? '1' : '0') + packet.data.slice(1) }),
    async () => {
      const other = await pair();
      verify(other);
      return other.joiner.consent();
    },
  ]) {
    const session = await pair();
    verify(session);
    const [own, packet] = await Promise.all([session.initiator.consent(), session.joiner.consent()]);
    await assert.rejects(session.initiator.receiveConsent(await modify(packet, own)));
    await assert.rejects(session.initiator.receiveConsent(packet), /closed/);
  }
  const session = await pair();
  verify(session);
  const packet = await session.joiner.consent();
  await session.initiator.receiveConsent(packet);
  await assert.rejects(session.initiator.receiveConsent(packet), /Invalid peer consent/);
});

test('invitation, handshake and established session expire', async test => {
  let now = Date.now();
  test.mock.method(Date, 'now', () => now);
  const session = await pair();
  verify(session);
  const pending = await inviteHost();
  const join = await joinInvite(pending.invitation);
  now = pending.invitation.expires;
  await assert.rejects(joinInvite(pending.invitation), /expired/);
  await assert.rejects(pending.accept(join.response), /expired/);
  await assert.rejects(session.initiator.consent(), /expired/);
});

test('different sessions produce distinct codes and can be explicitly closed', async () => {
  const first = await pair();
  const second = await pair();
  assert.notEqual(first.initiator.code, second.joiner.code);
  verify(first);
  first.initiator.close();
  await assert.rejects(first.initiator.consent(), /closed/);
});

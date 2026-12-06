test('changed offer, substituted key and absent proof each close the session', () => {
  for (const attack of ['offer', 'key', 'proof', 'context', 'other-session']) {
    const a = make('initiator', 'A\nB');
    const b = make('joiner', 'B');
    const x = a.offer(), y = b.offer();
    if (attack === 'offer') y.points.reverse();
    if (attack === 'key') y.key = y.points[0];
    a.reply(y);
    const reply = b.reply(x);
    if (attack === 'proof') delete reply.proof;
    if (attack === 'context') reply.context = y.points[0];
    if (attack === 'other-session') {
      const stranger = startPaddedParticipant({role:'joiner', session:'b'.repeat(32), text:'B', consent:true});
      stranger.offer();
      const foreign = stranger.reply({...x,session:'b'.repeat(32)});
      Object.assign(reply, foreign, {session:x.session});
    }
    assert.throws(() => a.finish(reply), /proof verification failed|Unexpected comparison message/);
    assert.throws(() => a.finish(reply), /Unexpected comparison stage/);
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startParticipant, startPaddedParticipant } from './psi.mjs';
import { intersectSamples } from '../../dist/compare.mjs';

const full = Array.from({ length: 128 }, (_, i) => 'ITEM-' + i).join('\n');
const make = (role, text, start = startPaddedParticipant) =>
  start({ role, text, consent: true, session: 'a'.repeat(32) });

test('malformed and reflected offers close either role before a reply', () => {
  for (const role of ['initiator', 'joiner']) {
    for (const alter of [
      (m, own) => { m.key = own.key; },
      m => { m.key = '0'.repeat(64); },
      m => { m.points[127] = m.points[0]; },
      m => { m.points[0] = '0'.repeat(64); },
      m => { m.points[42] = 'f'.repeat(64); },
      m => { m.points.push(m.points[0]); },
      m => { m.role = role; },
    ]) {
      const a = make(role, 'A');
      const own = a.offer();
      const m = structuredClone(own);
      m.role = role === 'initiator' ? 'joiner' : 'initiator';
      m.key = own.points[1];
      alter(m, own);
      assert.throws(() => a.reply(m));
      assert.throws(() => a.reply(m), /Unexpected comparison stage/);
    }
  }
});

test('padded peers always exchange 128 points and return only real matches', () => {
  for (const [left, right] of [['', ''], ['A', 'B'], ['ITEM-42', full],
    ['ITEM-3\nITEM-3\nITEM-1', full], [full, full]]) {
    const a = make('initiator', left);
    const b = make('joiner', right);
    const x = a.offer(), y = b.offer();
    const u = a.reply(y), v = b.reply(x);
    for (const m of [x,y,u,v]) assert.equal(m.points.length, 128);
    assert.deepEqual(a.finish(v), intersectSamples(left, right));
    assert.deepEqual(b.finish(u), intersectSamples(right, left));
  }
});

test('padded mode rejects short messages and incompatible peers', () => {
  for (const legacy of [true, false]) {
    const a = make('initiator', 'A');
    a.offer();
    const m = make('joiner', full, legacy ? startParticipant : startPaddedParticipant).offer();
    if (!legacy) m.points.pop();
    assert.throws(() => a.reply(m), /Unexpected comparison message/);
    assert.throws(() => a.reply(m), /Unexpected comparison stage/);
  }
});

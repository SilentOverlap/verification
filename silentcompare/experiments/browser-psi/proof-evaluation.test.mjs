// Standalone RFC 9497 feasibility test. This is not the live PSI protocol.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ristretto255_oprf } from '@noble/curves/ed25519.js';

test('128-entry proof binds the ordered batch and the expected key', () => {
  const api = ristretto255_oprf.voprf;
  const { secretKey, publicKey } = api.generateKeyPair();
  const items = Array.from({length:128}, (_, i) => {
    const input = new TextEncoder().encode('synthetic-session-A:item-' + i);
    return {input, ...api.blind(input)};
  });
  const { evaluated, proof } = api.blindEvaluateBatch(secretKey, publicKey, items.map(i => i.blinded));
  const batch = items.map((item,i) => ({...item, evaluated:evaluated[i]}));
  assert.equal(api.finalizeBatch(batch, publicKey, proof).length, 128);
  const swapped = batch.map((item,i) => ({...item, evaluated:evaluated[127-i]}));
  assert.throws(() => api.finalizeBatch(swapped, publicKey, proof));
  assert.throws(() => api.finalizeBatch(batch.slice(1), publicKey, proof));
  assert.throws(() => api.finalizeBatch(batch, api.generateKeyPair().publicKey, proof));
  const changed = proof.slice();
  changed[0] ^= 1;
  assert.throws(() => api.finalizeBatch(batch, publicKey, changed));
  assert.equal(proof.length,64);
});

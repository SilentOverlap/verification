import { ristretto255, ristretto255_hasher, ristretto255_oprf } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes } from '@noble/curves/utils.js';
import { distinctLines } from '../../dist/compare.mjs';

const version = 'compare-psi-experiment-v1';
const maxItems = 128;
const maxTextLength = 16_384;
const roles = ['initiator', 'joiner'];
const encoder = new TextEncoder();
const { Point } = ristretto255;

function encode(point) {
  return point.toHex();
}

function shuffle(values) {
  const random = new Uint32Array(1);
  for (let i = values.length - 1; i > 0; i--) {
    const bound = i + 1;
    const limit = 2 ** 32 - (2 ** 32 % bound);
    do {
      crypto.getRandomValues(random);
    } while (random[0] >= limit);
    const j = random[0] % bound;
    [values[i], values[j]] = [values[j], values[i]];
  }
}

function readPoints(message, session, role, stage, expectedLength, wireVersion) {
  const extra = wireVersion === proofVersion ? (stage === 'offer' ? 1 : 2) : 0;
  if (!message || Object.keys(message).length !== 5 + extra ||
      message.version !== wireVersion || message.session !== session ||
      message.role !== role || message.stage !== stage ||
      !Array.isArray(message.points) || message.points.length > maxItems ||
      (expectedLength !== undefined && message.points.length !== expectedLength)) {
    throw new Error('Unexpected comparison message');
  }
  const seen = new Set();
  return Array.from(message.points, value => {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value) || seen.has(value)) {
      throw new Error('Invalid blinded point');
    }
    const point = Point.fromHex(value);
    if (point.is0()) throw new Error('Invalid blinded point');
    seen.add(value);
    return point;
  });
}

export function comparisonItems(text) {
  if (typeof text !== 'string' || text.length > maxTextLength) {
    throw new Error('This list is too long. Shorten it and try again.');
  }
  const items = [...distinctLines(text)];
  if (items.length > maxItems) throw new Error('Enter no more than 128 distinct items.');
  // TextEncoder replaces unpaired surrogates, which could otherwise cause false matches.
  if (items.some(item => !item.isWellFormed())) {
    throw new Error('The list contains invalid text. Check the pasted text and try again.');
  }
  return items;
}

export function startParticipant({ session, role, text, consent }) {
  return participant({ session, role, text, consent }, false);
}

const proofVersion = 'compare-psi-padded-dleq-v1';
const api = ristretto255_oprf.voprf;

function checkedPoint(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw Error('Invalid proof point');
  const point = Point.fromHex(value);
  if (point.is0()) throw Error('Invalid proof point');
  return point.toBytes();
}

// The extra pair binds the proof to both offers, their roles and the session.
// It is never included in the set used to report matches.
function contextPoint(session, sender, local, remote) {
  const ordered = local.role === 'initiator' ? [local, remote] : [remote, local];
  const data = [proofVersion, session, sender, ...ordered.map(m => [m.key, m.points])];
  return ristretto255_hasher.hashToCurve(encoder.encode(JSON.stringify(data)), {
    DST: 'SILENTCOMPARE-DLEQ-CONTEXT-V1',
  }).toBytes();
}

export function startPaddedParticipant(options) {
  return participant(options, true);
}

function participant({ session, role, text, consent }, padded) {
  if (consent !== true) throw new Error('Local consent required');
  if (typeof session !== 'string' || !/^[a-f0-9]{32}$/.test(session) || !roles.includes(role)) {
    throw new Error('Invalid comparison inputs');
  }
  let items = comparisonItems(text);

  let scalar;
  do {
    scalar = ristretto255_hasher.hashToScalar(crypto.getRandomValues(new Uint8Array(32)), {
      DST: 'SILENTOVERLAP-COMPARE-PSI-V1-SCALAR',
    });
  } while (scalar === 0n);

  const peerRole = roles.find(value => value !== role);
  const wireVersion = padded ? proofVersion : version;
  let local, remote;
  const envelope = (stage, points) => ({ version: wireVersion, session, role, stage, points });
  let next = 'offer';
  let peerDoubles;
  let offerOrder;

  function requireStage(stage) {
    if (next !== stage) throw new Error('Unexpected comparison stage');
  }

  function close() {
    next = 'closed';
    scalar = undefined;
    local = remote = undefined;
    peerDoubles = undefined;
    offerOrder = undefined;
    items = undefined;
  }

  return {
    offer() {
      requireStage('offer');
      offerOrder = Array.from({ length: padded ? maxItems : items.length }, (_, index) => index);
      shuffle(offerOrder);
      const points = offerOrder.map(index => {
        const dummy = index >= items.length;
        const input = dummy ? crypto.getRandomValues(new Uint8Array(32)) : encoder.encode(session + ':' + items[index]);
        const point = ristretto255_hasher.hashToCurve(input, {
          DST: dummy ? 'SILENTOVERLAP-COMPARE-PSI-V1-PADDING' : 'SILENTOVERLAP-COMPARE-PSI-V1-ITEM',
        });
        return encode(point.multiply(scalar));
      });
      next = 'reply';
      const offer = envelope('offer', points);
      if (padded) {
        offer.key = encode(Point.BASE.multiply(scalar));
        local = { ...offer, points: points.slice() };
      }
      return offer;
    },
    reply(message) {
      requireStage('reply');
      try {
        const inputs = readPoints(message, session, peerRole, 'offer', padded ? maxItems : undefined, wireVersion);
        if (padded) {
          checkedPoint(message.key);
          if (message.key === local.key) throw Error('Reflected proof key');
          remote = { ...message, points: message.points.slice() };
          const batch = inputs.map(p => p.toBytes());
          batch.push(contextPoint(session, role, local, remote));
          const { evaluated, proof } = api.blindEvaluateBatch(Point.Fn.toBytes(scalar), checkedPoint(local.key), batch);
          scalar = undefined;
          const context = bytesToHex(evaluated.pop());
          const points = evaluated.map(p => bytesToHex(p));
          peerDoubles = new Set(points);
          next = 'finish';
          return { ...envelope('reply', points), context, proof: bytesToHex(proof) };
        }
        const points = inputs.map(point => encode(point.multiply(scalar)));
        peerDoubles = new Set(points);
        next = 'finish';
        return envelope('reply', points);
      } catch (error) {
        close();
        throw error;
      }
    },
    finish(message) {
      requireStage('finish');
      try {
        const points = readPoints(message, session, peerRole, 'reply', offerOrder.length, wireVersion);
        if (padded) {
          if (typeof message.proof !== 'string' || !/^[a-f0-9]{128}$/.test(message.proof)) throw Error('Invalid proof');
          const inputs = local.points.map(checkedPoint);
          inputs.push(contextPoint(session, peerRole, local, remote));
          const outputs = points.map(p => p.toBytes());
          outputs.push(checkedPoint(message.context));
          // Noble exposes proof verification through finalizeBatch. The PSI uses
          // only its verification step. Discard the unrelated OPRF hashes.
          api.finalizeBatch(inputs.map((blinded, i) => ({
            blinded, evaluated: outputs[i], input: blinded, blind: Point.Fn.toBytes(1n),
          })), checkedPoint(remote.key), hexToBytes(message.proof));
        }
        const hits = new Set();
        points.forEach((point, index) => {
          if (peerDoubles.has(encode(point))) hits.add(offerOrder[index]);
        });
        return items.filter((_, index) => hits.has(index));
      } finally {
        close();
      }
    },
    close,
  };
}

import { startPaddedParticipant } from '../browser-psi/psi.mjs';

const version = 'silentcompare-session-v3';
const lifetime = 10 * 60_000;
const maxCiphertext = 24_000;
const curve = { name: 'ECDH', namedCurve: 'P-256' };
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function hex(bytes) {
  let output = '';
  for (const byte of new Uint8Array(bytes)) output += byte.toString(16).padStart(2, '0');
  return output;
}

function fromHex(value) {
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function validHex(value, digits) {
  return typeof value === 'string' && value.length === digits && /^[a-f0-9]+$/.test(value);
}

function assertLive(expires, now) {
  if (!Number.isSafeInteger(expires) || expires <= now || expires > now + lifetime) {
    throw new Error('Invitation expired or invalid');
  }
}

function validInvite(invite) {
  if (!invite || invite.version !== version || !validHex(invite.session, 32) ||
      !validHex(invite.hostKey, 130) || !Number.isSafeInteger(invite.expires)) throw new Error('Invalid invitation');
  return Object.freeze({
    version, session: invite.session, hostKey: invite.hostKey, expires: invite.expires,
  });
}

async function makeKey() {
  const pair = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
  return { secret: pair.privateKey, publicKey: hex(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

async function channel(invite, joinKey, role, secret, now) {
  assertLive(invite.expires, now());
  if (!validHex(joinKey, 130) || joinKey === invite.hostKey) throw new Error('Invalid peer key');
  const peerHex = role === 'initiator' ? joinKey : invite.hostKey;
  const peerKey = await crypto.subtle.importKey('raw', fromHex(peerHex), curve, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: peerKey }, secret, 256);
  const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const transcript = JSON.stringify([version, invite.session, invite.expires, invite.hostKey, joinKey]);
  const salt = await crypto.subtle.digest('SHA-256', encoder.encode(transcript));
  const derive = label => ({ name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(label) });
  const keyFor = sender => crypto.subtle.deriveKey(derive(sender), material, { name: 'AES-GCM', length: 256 },
    false, [sender === role ? 'encrypt' : 'decrypt']);
  const otherRole = role === 'initiator' ? 'joiner' : 'initiator';
  const code = hex(await crypto.subtle.deriveBits(derive('verification-code'), material, 80))
    .match(/.{4}/g).join('-');
  let [sendKey, receiveKey] = await Promise.all([keyFor(role), keyFor(otherRole)]);
  assertLive(invite.expires, now());
  let verified = false;
  let sentConsent = false;
  let receivedConsent = false;
  let closed = false;
  let busy = false;
  let participant;

  function close() {
    closed = true;
    participant?.close();
    participant = undefined;
    sendKey = undefined;
    receiveKey = undefined;
  }

  function live() {
    if (closed) throw new Error('Session closed');
    assertLive(invite.expires, now());
  }

  async function perform(operation) {
    if (busy) throw new Error('Session operation already in progress');
    busy = true;
    try {
      live();
      return await operation();
    } catch (error) {
      close();
      throw error;
    } finally {
      busy = false;
    }
  }

  function aad(sender, stage) {
    return encoder.encode(JSON.stringify([transcript, sender, stage]));
  }

  async function seal(stage, payload) {
    // JSON permits trailing spaces. Pad inside authentication, before encryption.
    let bytes = encoder.encode(JSON.stringify(payload));
    if (stage === 'offer' || stage === 'reply') {
      const padded = new Uint8Array(9216).fill(32);
      padded.set(bytes);
      bytes = padded;
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: aad(role, stage),
    }, sendKey, bytes);
    live();
    return { version, stage, iv: hex(iv), data: hex(data) };
  }

  async function open(stage, packet) {
    if (!packet || packet.version !== version || packet.stage !== stage ||
        !validHex(packet.iv, 24) || typeof packet.data !== 'string' ||
        packet.data.length < 32 || packet.data.length > maxCiphertext ||
        packet.data.length % 2 !== 0 ||
        !validHex(packet.data, packet.data.length)) throw new Error('Invalid session message');
    const bytes = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: fromHex(packet.iv), additionalData: aad(otherRole, stage),
    }, receiveKey, fromHex(packet.data));
    live();
    return JSON.parse(decoder.decode(bytes));
  }

  function requireConsent() {
    if (!verified || !sentConsent || !receivedConsent) throw new Error('Both participants must consent');
  }

  function completeVerification(codesMatch) {
    if (busy) throw new Error('Session operation already in progress');
    try {
      live();
      if (verified || !codesMatch) throw new Error('Peer verification failed');
      verified = true;
    } catch (error) {
      close();
      throw error;
    }
  }

  return {
    code,
    confirm(peerCode) {
      completeVerification(typeof peerCode === 'string' && peerCode.trim().toLowerCase() === code);
    },
    confirmDisplayedCodeMatch() {
      completeVerification(true);
    },
    consent() {
      return perform(async () => {
        if (!verified || sentConsent) throw new Error('Consent requires peer verification and is single-use');
        const packet = await seal('consent', true);
        sentConsent = true;
        return packet;
      });
    },
    receiveConsent(packet) {
      return perform(async () => {
        if (!verified || receivedConsent || await open('consent', packet) !== true) {
          throw new Error('Invalid peer consent');
        }
        receivedConsent = true;
      });
    },
    offer(text, start = startPaddedParticipant) {
      return perform(async () => {
        requireConsent();
        if (participant) throw new Error('Comparison already started');
        participant = start({ session: invite.session, role, text, consent: true });
        const offer = await participant.offer();
        live();
        return seal('offer', offer);
      });
    },
    reply(packet) {
      return perform(async () => {
        requireConsent();
        if (!participant) throw new Error('Send an offer first');
        const payload = await open('offer', packet);
        const reply = await participant.reply(payload);
        live();
        return seal('reply', reply);
      });
    },
    finish(packet) {
      return perform(async () => {
        requireConsent();
        if (!participant) throw new Error('Send an offer first');
        const payload = await open('reply', packet);
        const overlap = await participant.finish(payload);
        live();
        close();
        return overlap;
      });
    },
    close,
  };
}

export async function inviteHost({ register } = {}) {
  const { publicKey, secret } = await makeKey();
  const session = hex(crypto.getRandomValues(new Uint8Array(16)));
  const { expires, now } = register
    ? await register(session)
    : { expires: Date.now() + lifetime, now: Date.now };
  const invitation = validInvite({
    version, session, expires, hostKey: publicKey,
  });
  assertLive(invitation.expires, now());
  let privateKey = secret;
  let cancelled = false;
  return {
    invitation,
    async accept(response) {
      if (!privateKey) throw new Error('Invitation already used');
      const reservedKey = privateKey;
      privateKey = undefined;
      if (!response || response.version !== version || response.session !== invitation.session) {
        throw new Error('Invalid invitation response');
      }
      const participant = await channel(invitation, response.joinKey, 'initiator', reservedKey, now);
      if (cancelled) {
        participant.close();
        throw new Error('Invitation closed');
      }
      return participant;
    },
    close() {
      cancelled = true;
      privateKey = undefined;
    },
  };
}

export async function joinInvite(input, { claim } = {}) {
  const invitation = validInvite(input);
  if (!claim) assertLive(invitation.expires, Date.now());
  const { publicKey, secret } = await makeKey();
  const response = { version, session: invitation.session, joinKey: publicKey };
  const now = claim ? await claim(response) : Date.now;
  const participant = await channel(invitation, publicKey, 'joiner', secret, now);
  return { response, participant };
}

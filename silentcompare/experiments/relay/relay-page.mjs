import { inviteHost, joinInvite } from '../session/session.mjs';
import { reviewList } from './list-review.mjs';
import { readListFile, appendColumn, removeDuplicates } from './list-file.mjs';
import { drawInvite } from './invite-qr.mjs';

const $ = id => document.getElementById(id);
// A pasted invitation can be a same-document navigation. Scrub the current
// history entry in both paths, including when the invitation cannot be used.
function takeInvitation() {
  const hash = location.hash;
  const hasInvite = hash && hash !== '#main';
  if (hasInvite || location.search) history.replaceState(null, '', location.pathname);
  if (!hasInvite) return '';
  return hash.length > 2049 ? 'invalid' : hash.slice(1);
}
let fragment = takeInvitation();
const controller = new AbortController();
const transientStatuses = [502, 503, 504];
const reconnecting = 'Connection interrupted. Retrying…';
const coolingDown = 'Too many requests from this network. Waiting to retry…';
class RateLimited extends Error {}
let id;
let authorization;
let host;
let peer;
let busy = false;
let expiry;
let tick;
let timing;
let completed = false;

function backgroundParticipant(options) {
  const worker = new Worker('./psi-worker.js');
  let pending;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    worker.terminate();
    pending?.reject(new Error('Comparison stopped'));
    pending = undefined;
    options = undefined;
  }
  worker.onerror = worker.onmessageerror = close;
  worker.onmessage = ({ data }) => {
    if (!pending || data.failed || data.stage !== pending.stage) return close();
    pending.resolve(data.result);
    pending = undefined;
  };
  function call(stage, value) {
    return new Promise((resolve, reject) => {
      if (closed || pending) throw Error('Comparison unavailable');
      pending = { stage, resolve, reject };
      worker.postMessage({ stage, value });
    });
  }
  return {
    offer() {
      const result = call('offer', options);
      options = undefined;
      return result;
    },
    reply: value => call('reply', value),
    finish: value => call('finish', value),
    close,
  };
}

function status(message) {
  $('status').textContent = message;
}

function clear() {
  clearTimeout(expiry);
  clearTimeout(tick);
  $('session-time').hidden = true;
  $('countdown').textContent = '';
  hideQR();
  timing = undefined;
  fragment = '';
  controller.abort();
  host?.close();
  peer?.close();
  host = undefined;
  peer = undefined;
  id = undefined;
  authorization = undefined;
  for (const name of ['begin', 'outgoing', 'verification', 'advance', 'result']) $(name).hidden = true;
  for (const name of ['outbound', 'incoming']) $(name).value = '';
  resetImport();
  renderReview();
  $('verification-code').textContent = '';
  $('copy-status').textContent = '';
  $('receipt-status').textContent = '';
  $('matches').replaceChildren();
  $('end').hidden = false;
}

function expire() {
  clear();
  status('This session expired. Start a new session to compare again.');
}

function stopped() {
  if (timing && timing.now() >= timing.expires) expire();
  return controller.signal.aborted;
}

function begin(clock) {
  const remaining = clock.expires - clock.now();
  if (remaining <= 0 || remaining > 600_000) throw new Error('Invalid expiry');
  timing = clock;
  $('begin').hidden = true;
  $('end').hidden = false;
  expiry = setTimeout(expire, remaining);
  refreshTime();
}

function refreshTime() {
  clearTimeout(tick);
  if (!timing) return;
  const left = timing.expires - timing.now();
  if (left <= 0) return expire();
  const seconds = Math.ceil(left / 1000);
  const two = n => String(n).padStart(2, '0');
  $('countdown').textContent = two(Math.floor(seconds / 60)) + ':' + two(seconds % 60);
  $('session-time').classList.toggle('soon', seconds <= 60);
  $('session-time').hidden = false;
  tick = setTimeout(refreshTime, left - (seconds - 1) * 1000);
}

function elapsedClock() {
  // Some phones suspend monotonic time while asleep. Compare elapsed durations,
  // never absolute device time against the server's timestamp.
  const monotonic = performance.now(), wall = Date.now();
  return () => Math.max(Math.floor(performance.now() - monotonic), Date.now() - wall);
}

function synchronize({ time, expires }, elapsed) {
  if (!Number.isSafeInteger(time) || !Number.isSafeInteger(expires) || expires <= time || expires - time > 600_000) {
    throw new Error('Invalid relay timing');
  }
  // Count the whole request toward expiry so network latency never lengthens the local window.
  return { expires, now: () => time + elapsed() };
}

async function run(action) {
  if (stopped() || busy) return;
  busy = true;
  try {
    await action();
  } catch (error) {
    if (!stopped()) {
      endSession();
      status(error instanceof RateLimited
        ? 'Too many requests from this network. Wait a minute, then start a new session with your partner.'
        : 'This session ended or could not continue. Start a new session with your partner.');
    }
  } finally {
    busy = false;
  }
}

function waitForRetry(ms) {
  const { signal } = controller;
  signal.throwIfAborted();
  return new Promise(resolve => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

async function relay(method, stage = '', data, token = authorization) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  const body = data === undefined ? undefined : JSON.stringify(data);
  const attempts = method === 'POST' ? 1 : 3;
  const previousStatus = $('status').textContent;
  try {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (stopped()) controller.signal.throwIfAborted();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4_000)]);
      try {
        const response = await fetch('/relay/' + id + stage, {
          method, headers, signal, body, redirect: 'error', credentials: 'omit', cache: 'no-store',
        });
        if (response.ok) {
          const result = response.status === 204 ? undefined : await response.json();
          if (stopped()) controller.signal.throwIfAborted();
          return result;
        }
        if (response.status === 429) {
          // Only repeat an idempotent operation, using the original sealed message.
          const seconds = response.headers.get('Retry-After');
          await response.body?.cancel();
          if ((method !== 'GET' && method !== 'PUT') || attempt + 1 >= attempts) throw new RateLimited();
          if (stopped()) controller.signal.throwIfAborted();
          if (!completed) status(coolingDown);
          const delay = /^(?:[1-9]|10)$/.test(seconds) ? Number(seconds) : 10;
          await waitForRetry(delay * 1000);
          continue;
        }
        if (!transientStatuses.includes(response.status)) break;
        await response.body?.cancel();
      } catch (error) {
        if (controller.signal.aborted || !(error instanceof TypeError || error.name === 'TimeoutError')) throw error;
      }
      if (attempt + 1 < attempts) {
        if (!completed) status(reconnecting);
        await waitForRetry(300 * (attempt + 1));
      }
    }
    throw new Error('Relay unavailable');
  } finally {
    if (!controller.signal.aborted && [reconnecting, coolingDown].includes($('status').textContent)) status(previousStatus);
  }
}

async function checkPartnerReceipt() {
  const field = $('receipt-status');
  field.textContent = 'Waiting for your partner’s browser to confirm receipt.';
  const deadline = performance.now() + 30_000;
  try {
    await relay('PUT', '/done', {});
    while (!controller.signal.aborted && performance.now() < deadline) {
      const receipt = await relay('GET', '/done');
      if (receipt?.confirmed === true) {
        if (!controller.signal.aborted) field.textContent = 'Your partner’s browser confirmed receipt.';
        return;
      }
      await waitForRetry(750);
    }
  } catch {
    // A missing confirmation does not change the result calculated in this browser.
  } finally {
    // Only the displayed result and expiry timer are needed after this point.
    authorization = undefined;
    id = undefined;
  }
  if (!controller.signal.aborted) {
    field.textContent = 'Partner receipt could not be confirmed. Check with your partner.';
  }
}

async function receive(stage) {
  while (!controller.signal.aborted) {
    const message = await relay('GET', stage);
    if (message) return message;
    await waitForRetry(400);
  }
  controller.signal.throwIfAborted();
}

function verify() {
  hideQR();
  $('copy-status').textContent = '';
  $('outbound').value = '';
  $('outgoing').hidden = true;
  $('verification-code').textContent = peer.code;
  $('verification').hidden = false;
  $('verification-heading').focus();
  status('');
}

function hideQR() {
  $('qr-panel').hidden = true;
  const canvas = $('invite-qr');
  canvas.width = canvas.height = 0;
  $('toggle-qr').setAttribute('aria-expanded', 'false');
  $('toggle-qr').textContent = 'Show QR code';
}

$('toggle-qr').addEventListener('click', () => {
  if (stopped() || $('outgoing').hidden || !$('outbound').value) return;
  if (!$('qr-panel').hidden) return hideQR();
  try {
    drawInvite($('invite-qr'), $('outbound').value);
    if (stopped()) return;
    $('qr-panel').hidden = false;
    $('toggle-qr').setAttribute('aria-expanded', 'true');
    $('toggle-qr').textContent = 'Hide QR code';
  } catch {
    hideQR();
    $('copy-status').textContent = 'QR code unavailable. Copy the invitation link instead.';
  }
});

$('copy-invite').addEventListener('click', async () => {
  const link = $('outbound');
  if (stopped() || !link.value || $('outgoing').hidden) return;
  try {
    await navigator.clipboard.writeText(link.value);
    if (!stopped() && link.value) $('copy-status').textContent = 'Link copied.';
  } catch {
    if (stopped() || !link.value) return;
    link.focus();
    link.select();
    $('copy-status').textContent = 'Copy the selected link manually.';
  }
});

$('create').addEventListener('click', () => run(async () => {
  let access;
  const created = await inviteHost({
    async register(session) {
      id = session;
      const started = elapsedClock();
      const registered = await relay('POST', '', {});
      controller.signal.throwIfAborted();
      authorization = registered.host;
      access = registered.invite;
      const timing = synchronize(registered, started);
      begin(timing);
      return timing;
    },
  });
  if (stopped()) return created.close();
  host = created;
  const { invitation } = host;
  const url = new URL(location.origin + location.pathname);
  url.hash = encodeURIComponent(JSON.stringify({ invitation, access }));
  $('outbound').value = url.href;
  $('outgoing').hidden = false;
  status('Waiting for your partner to join. This page will update automatically once your partner joins the session.');
  const accepted = await host.accept(await receive('/response'));
  if (stopped()) return accepted.close();
  peer = accepted;
  verify();
}));

$('join').addEventListener('click', () => run(async () => {
  $('end').hidden = false;
  const encoded = fragment;
  fragment = '';
  const link = JSON.parse(decodeURIComponent(encoded));
  const { invitation, access } = link;
  if (Object.keys(link).length !== 2 || !invitation || Object.keys(invitation).length !== 4 ||
      typeof access !== 'string' || !/^[0-9a-f]{64}$/.test(access)) throw Error('Invalid invitation');
  id = invitation.session;
  const joined = await joinInvite(invitation, {
    async claim(response) {
      const started = elapsedClock();
      const joined = await relay('POST', '/join', { ...response, expires: invitation.expires }, access);
      controller.signal.throwIfAborted();
      authorization = joined.guest;
      if (joined.expires !== invitation.expires) throw new Error('Invitation expiry mismatch');
      const timing = synchronize(joined, started);
      begin(timing);
      return timing.now;
    },
  });
  if (stopped()) return joined.participant.close();
  peer = joined.participant;
  verify();
}));

$('codes-match').addEventListener('click', () => {
  run(() => {
    peer.confirmDisplayedCodeMatch();
    $('verification-code').textContent = '';
    $('verification').hidden = true;
    $('advance').hidden = false;
    updateReview();
    $('incoming').focus();
  });
});

const inputField = $('incoming');
const fileDialog = $('import-dialog');
const filePicker = $('list-file');
let selection;
let reading = false;

function resetImport() {
  selection = undefined;
  reading = false;
  filePicker.value = '';
  $('choose-file').disabled = false;
  $('advance').querySelector('button[type="submit"]').disabled = false;
  $('file-column').replaceChildren();
  $('skip-header').checked = false;
  for (const name of ['file-status', 'import-preview', 'import-count']) $(name).textContent = '';
  fileDialog.close();
}

function canEdit() {
  return !stopped() && !busy && peer && !$('advance').hidden;
}

function previewColumn() {
  if (!canEdit() || !selection) return;
  $('import-preview').textContent = '';
  $('import-preview').hidden = true;
  $('add-file').disabled = true;
  try {
    const next = appendColumn(inputField.value, selection.rows, $('file-column').selectedIndex, $('skip-header').checked);
    $('import-preview').textContent = next.values.join('\n');
    $('import-preview').hidden = false;
    $('import-count').textContent = 'Rows to add · ' + next.values.length + '   /   Distinct items after import · ' + next.count + ' of 128';
    $('add-file').disabled = false;
    return next;
  } catch (error) {
    $('import-count').textContent = error.message;
  }
}

$('choose-file').addEventListener('click', () => {
  if (!canEdit() || reading || selection) return;
  $('file-status').textContent = '';
  filePicker.click();
});
filePicker.addEventListener('change', async () => {
  const file = filePicker.files[0];
  filePicker.value = '';
  if (!file || !canEdit() || reading || selection) return;
  reading = true;
  $('choose-file').disabled = true;
  $('advance').querySelector('button[type="submit"]').disabled = true;
  $('file-status').textContent = 'Reading file in this browser…';
  try {
    const parsed = await readListFile(file);
    if (!canEdit()) return;
    reading = false;
    selection = parsed;
    $('file-status').textContent = '';
    $('column-label').hidden = parsed.rows[0].length < 2;
    $('header-label').hidden = !parsed.csv;
    parsed.rows[0].forEach((_, index) => $('file-column').add(new Option('Column ' + (index + 1), index)));
    previewColumn();
    fileDialog.showModal();
  } catch (error) {
    if (!canEdit()) return;
    const message = reading ? error.message : 'Could not open the preview. Paste your list instead.';
    resetImport();
    $('file-status').textContent = message;
  }
});
$('file-column').addEventListener('change', previewColumn);
$('skip-header').addEventListener('change', previewColumn);
$('cancel-file').addEventListener('click', resetImport);
fileDialog.addEventListener('cancel', resetImport);
$('add-file').addEventListener('click', () => {
  const next = previewColumn();
  if (!next) return;
  inputField.value = next.text;
  resetImport();
  updateReview();
  $('file-status').textContent = 'Items added. Review your list before comparing.';
  inputField.focus();
});
$('deduplicate').addEventListener('click', () => {
  if (!canEdit() || $('deduplicate').hidden) return;
  inputField.value = removeDuplicates(inputField.value);
  updateReview();
  $('file-status').textContent = 'Removed duplicates. Kept the first occurrence of each item.';
  inputField.focus();
});

function renderReview({count = '', duplicates = '', warnings = [], error = ''} = {}) {
  $('deduplicate').hidden = !(parseInt(duplicates, 10) > 0);
  // Announce changes to the summary, not every keystroke within an item.
  for (const [id, value] of [['list-count', count], ['duplicate-count', duplicates], ['list-error', error]]) {
    if ($(id).textContent !== value) $(id).textContent = value;
  }
  $('list-error').hidden = !error;
  const list = $('list-warnings');
  if (list.textContent !== warnings.join('')) {
    list.replaceChildren(...warnings.map(message => {
      const row = document.createElement('li');
      row.textContent = message;
      return row;
    }));
  }
  list.hidden = !warnings.length;
  if (error) inputField.setAttribute('aria-invalid', 'true');
  else inputField.removeAttribute('aria-invalid');
}

function updateReview() {
  if (stopped() || $('advance').hidden) return false;
  if (!reading) $('file-status').textContent = '';
  $('load-sample').disabled = inputField.value.length > 0;
  const review = reviewList(inputField.value);
  renderReview(review);
  return !review.error;
}
inputField.addEventListener('input', updateReview);
$('load-sample').addEventListener('click', () => {
  if (stopped() || busy || !peer || $('advance').hidden || inputField.value.length) return;
  inputField.value = host ? 'Mini golf\nKaraoke\nPizza' : 'Pizza\nBowling\nKaraoke';
  updateReview();
  status('');
  inputField.focus();
});

$('advance').addEventListener('submit', event => {
  event.preventDefault();
  if (reading || selection || !canEdit()) return;
  run(async () => {
    const input = $('incoming');
    let text = input.value;
    if (!updateReview()) {
      input.focus();
      return;
    }
    input.value = '';
    $('advance').hidden = true;
    resetImport();
    renderReview();
    status('Waiting for your partner to agree.');
    await relay('PUT', '/consent', await peer.consent());
    await peer.receiveConsent(await receive('/consent'));
    status('Waiting for your partner’s comparison.');
    const offer = peer.offer(text, backgroundParticipant);
    text = undefined;
    await relay('PUT', '/offer', await offer);
    await relay('PUT', '/reply', await peer.reply(await receive('/offer')));
    const reply = await receive('/reply');
    status('Checking your partner’s reply…');
    let items;
    try {
      items = await peer.finish(reply);
    } catch {
      if (!controller.signal.aborted) {
        endSession();
        status('Your browser could not verify the reply. No results were shown here. Start a new session with your partner.');
      }
      return;
    }
    if (stopped()) return;
    completed = true;
    peer = undefined;
    host = undefined;
    $('matches').replaceChildren(...items.map(item => {
      const entry = document.createElement('li');
      entry.textContent = item;
      return entry;
    }));
    $('result').hidden = false;
    status(items.length ? 'Comparison complete.' : 'No shared items.');
    await checkPartnerReceipt();
  });
});

function endSession() {
  if (authorization && !completed) {
    fetch('/relay/' + id, {
      method: 'DELETE', headers: { Authorization: 'Bearer ' + authorization }, keepalive: true,
      redirect: 'error', credentials: 'omit', cache: 'no-store',
    }).catch(() => {});
  }
  clear();
}

window.addEventListener('pagehide', endSession);
window.addEventListener('hashchange', () => {
  const next = takeInvitation();
  if (!next || stopped()) return;
  if (busy || $('begin').hidden) {
    status('This tab already has a session. Open a new invitation in a separate tab.');
    return;
  }
  fragment = next;
  $('create').hidden = true;
  $('join').hidden = false;
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hideQR();
  refreshTime();
});
document.addEventListener('resume', refreshTime);
window.addEventListener('focus', refreshTime);
window.addEventListener('pageshow', event => {
  refreshTime();
  if (event.persisted) location.replace('./relay-session.html');
});

$('end').addEventListener('click', event => {
  event.preventDefault();
  endSession();
  location.assign('./relay-session.html');
});

$('create').hidden = !!fragment;
$('join').hidden = !fragment;

(() => {
  const root = document.getElementById('silentoverlap-investigator');
  const form = root.querySelector('form');
  const caseInput = root.querySelector("#so-case");
  const addressInput = root.querySelector("#so-addresses");
  const error = root.querySelector('.so-error');
  const agencies = Array.from(form.querySelectorAll('[name=agency]'));
  const agencyChoices = form.querySelector('.so-agencies');
  const sample = '0x' + 'b2'.repeat(20);
  const alertPanel = root.querySelector('[data-alerts]');
  const partnerConsent = root.querySelector('[data-partner-consent]');
  const advance = root.querySelector('[data-advance]');
  const entries = root.querySelector('[data-entries]');
  const management = root.querySelector('[data-manage]');
  const controls = root.querySelector('[data-controls]');
  const closeCase = root.querySelector('[data-close-case]');
  const closePrompt = root.querySelector('[data-close-prompt]');
  const cancelClose = root.querySelector('[data-cancel-close]');
  const closed = root.querySelector('[data-closed]');
  const current = root.querySelector('[data-current]');
  const limited = root.querySelector('[data-limited]');
  const term = root.querySelector('[data-term]');
  const renew = root.querySelector('[data-renew]');
  const links = document.querySelectorAll('[data-receiver-link], [data-receiver-receipt]');
  function receiverLinks(active) {
    // The fragment selects a fictional scene only. Never pass form values or case numbers.
    const scene = active ? '#' + receipt.agency + '-' + (receipt.alert ? 'alert' : 'quiet') : '';
    for (const a of links) a.href = 'receiving-agency-demo.html' + scene;
  }
  const nav = Array.from(root.querySelectorAll('[data-screen]'));
  const pages = Array.from(root.querySelectorAll('[data-page]'));
  const progress = root.querySelector('progress');
  const text = (name, value) => { root.querySelector('[data-' + name + ']').textContent = String(value); };
  const sampleQuota = 100;
  let receipt;
  let completionTimer;
  let sequence = 145;

  function show(screen) {
    if (screen === 'receipt' && !receipt) return;
    for (const item of nav) {
      if (item.dataset.screen === screen) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    for (const page of pages) page.hidden = page.dataset.page !== screen;
    alertPanel.hidden = screen !== 'receipt';
    receiverLinks(!alertPanel.hidden);
    if (screen === 'intake') {
      promptClosure(false);
      updateSummary();
    }
  }

  const base58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const xrplBase58 = 'rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz';
  const bech32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const bech32Generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  const bech32m = 0x2bc830a3;

  function decodeNumber(value, alphabet) {
    let result = 0n;
    const radix = BigInt(alphabet.length);
    for (const char of value) {
      const digit = alphabet.indexOf(char);
      if (digit < 0) return null;
      result = result * radix + BigInt(digit);
    }
    return result;
  }

  function decodeBase58(value, alphabet = base58) {
    let number = decodeNumber(value, alphabet);
    if (number === null) return [];
    const bytes = [];
    while (number > 0n) {
      bytes.push(Number(number & 255n));
      number >>= 8n;
    }
    for (const char of value) {
      if (char !== alphabet[0]) break;
      bytes.push(0);
    }
    return bytes.reverse();
  }

  function isIcapAddress(value) {
    const normalized = value.toUpperCase();
    if (!/^XE[0-9]{2}[0-9A-Z]{30,31}$/.test(normalized)) return false;
    const account = normalized.slice(4);
    const number = decodeNumber(account, '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    const checksum = (account + normalized.slice(0, 4)).replace(/[A-Z]/g, char => String(char.charCodeAt(0) - 55));
    return number < (1n << 160n) && BigInt(checksum) % 97n === 1n;
  }

  function bech32Checksum(prefix, words) {
    const codes = Array.from(prefix, char => char.charCodeAt(0));
    let checksum = 1;
    for (const word of [...codes.map(code => code >> 5), 0, ...codes.map(code => code & 31), ...words]) {
      const top = checksum >>> 25;
      checksum = ((checksum & 0x1ffffff) << 5) ^ word;
      for (const [index, generator] of bech32Generators.entries()) {
        if ((top >>> index) & 1) checksum ^= generator;
      }
    }
    return checksum;
  }

  function bech32ByteLength(words) {
    const bits = words.length * 5;
    const padding = bits % 8;
    if (padding > 4 || (words.at(-1) & ((1 << padding) - 1)) !== 0) return -1;
    return Math.floor(bits / 8);
  }

  function isBech32Address(value) {
    const lower = value.toLowerCase();
    const match = /^(bc|tb|bcrt|bnb|tbnb|sp|tsp)1([a-z0-9]{7,})$/.exec(lower);
    if (!match || (value !== lower && value !== value.toUpperCase())) return false;

    const [, prefix, data] = match;
    const words = Array.from(data, char => bech32.indexOf(char));
    if (words.includes(-1)) return false;
    const payload = words.slice(0, -6);
    const checksum = bech32Checksum(prefix, words);
    if (prefix === 'bnb' || prefix === 'tbnb') {
      return checksum === 1 && bech32ByteLength(payload) === 20;
    }

    const [version, ...program] = payload;
    const byteLength = bech32ByteLength(program);
    if (prefix === 'sp' || prefix === 'tsp') {
      return checksum === bech32m && version === 0 && byteLength === 66;
    }
    if (version === 0) return checksum === 1 && (byteLength === 20 || byteLength === 32);
    return checksum === bech32m && version <= 16 && byteLength >= 2 && byteLength <= 40;
  }

  function isMoneroAddress(value) {
    // CryptoNote encodes eight-byte blocks as eleven characters and the final five bytes as seven.
    const prefixes = value.length === 95 ? [18, 24, 36, 42, 53, 63] : [19, 25, 54];
    for (let offset = 0; offset < value.length; offset += 11) {
      const block = value.slice(offset, offset + 11);
      const fullBlock = block.length === 11;
      const number = decodeNumber(block, base58);
      if (number === null || number >= (1n << (fullBlock ? 64n : 40n))) return false;
      if (offset === 0 && !prefixes.includes(Number(number >> 56n))) return false;
    }
    return true;
  }

  function isXrpAddress(value) {
    if (!/^[rXT]/.test(value)) return false;
    const bytes = decodeBase58(value, xrplBase58);
    if (value.startsWith('r')) return bytes.length === 25 && bytes[0] === 0;
    if (bytes.length !== 35) return false;
    const [prefix, network] = bytes;
    const validPrefix = (prefix === 0x05 && network === 0x44) || (prefix === 0x04 && network === 0x93);
    const tagFlag = bytes[22];
    const reserved = bytes.slice(tagFlag === 0 ? 23 : 27, 31);
    return validPrefix && (tagFlag === 0 || tagFlag === 1) && reserved.every(byte => byte === 0);
  }

  function isAddressFormat(value) {
    // The longest supported format is a test-network Bitcoin Silent Payments address.
    if (!/^[0-9a-z]{14,117}$/i.test(value)) return false;
    if (/^(?:0x)?(?:41)?[0-9a-f]{40}$/i.test(value)) return true; // EVM or TRON hex
    if (isIcapAddress(value) || isBech32Address(value)) return true;
    if (value.length === 95 || value.length === 106) return isMoneroAddress(value);
    if (value.length > 47) return false;

    const bytes = decodeBase58(value);
    if (bytes.length === 32) return true; // Solana account or program-derived address
    if (bytes.length === 25 && [0x00, 0x05, 0x6f, 0xc4, 0x41].includes(bytes[0])) return true; // BTC or TRON
    return isXrpAddress(value);
  }

  function submission() {
    const routing = form.elements.routing.value;
    const addresses = addressInput.value.split(/\r\n?|\n/)
      .map((line, index) => ({value: line.trim(), lineNumber: index + 1}))
      .filter(address => address.value);
    const recipients = routing === 'network' ? agencies : agencies.filter(input => input.checked);
    return {routing, addresses, recipients};
  }

  function updateSummary() {
    const {routing, addresses, recipients} = submission();
    agencyChoices.hidden = routing !== 'selected';
    text('lines', addresses.length);
    text('quota', addresses.length);
    text('recipient-count', recipients.length);
    error.hidden = true;
    for (const input of form.querySelectorAll('[aria-errormessage="so-error"]')) {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-errormessage');
    }
  }

  function updateProgress() {
    const done = receipt.completed === receipt.total;
    controls.disabled = closeCase.disabled = !done || receipt.closed;
    progress.max = receipt.total;
    progress.value = receipt.completed;
    text('status', done ? 'Setup complete' : 'Processing');
    const agencyLabel = receipt.total === 1 ? 'agency' : 'agencies';
    text('progress-label', receipt.completed + ' of ' + receipt.total + ' ' + agencyLabel);
    text('progress-note', done ? 'All recipients returned a completion receipt.' : 'Waiting for completion receipts.');
  }

  function renderAlert(allowed) {
    receipt.alert = allowed;
    receipt.earlier = false;
    const notice = root.querySelector('[data-match-notice]');
    notice.hidden = !allowed;
    notice.textContent = allowed ? sample : '';
    text('alert-status', allowed ? 'Both investigators receive an alert. Your partner is ' + receipt.partner + '.' : 'No alerts to display.');
    text('receiver-receipt', 'View the partner’s workspace (new tab)');
    // A pending receipt can complete after the investigator returns to setup.
    receiverLinks(!alertPanel.hidden);
  }
  function monitoring() {
    const count = receipt.entries.size;
    const enabled = [...receipt.entries.values()].filter(Boolean).length;
    text('active-count', count);
    text('monitoring', receipt.closed ? 'Monitoring has stopped.' :
      !count ? 'Watchlist empty. Monitoring has stopped.' :
      receipt.expired ? 'Monitoring stopped when authorization expired. Neither side gets new alerts.' :
      receipt.completed < receipt.total ? 'Checking with partner agencies…' :
      !enabled ? 'All alerts paused.' :
      enabled + (enabled === 1 ? ' address' : ' addresses') + ' with alerts on.' +
      (enabled < count ? ' ' + (count - enabled) + ' paused.' : ''));
    root.querySelector('[data-missing]').hidden = receipt.entries.has(sample);
    if (receipt.limited) {
      renew.hidden = receipt.closed || !receipt.expired || !count;
      if (!count) {
        term.hidden = advance.hidden = true;
        text('event', 'No entries remain. Start a new demo to try another check.');
      }
    }
    if (receipt.alert && !receipt.earlier && (receipt.expired || !receipt.entries.get(sample))) {
      receipt.earlier = true;
      text('alert-status', 'Earlier alert from ' + receipt.partner + '. Both investigators received this alert.');
      text('receiver-receipt', 'View the partner’s earlier alert (new tab)');
    }
  }

  function promptClosure(show) {
    closePrompt.hidden = !show;
    closeCase.hidden = show;
    closeCase.setAttribute('aria-expanded', String(show));
    text('close-number', show ? root.querySelector('[data-result-case]').textContent : '');
    if (show) cancelClose.focus();
  }
  closeCase.addEventListener('click', () => promptClosure(true));
  cancelClose.addEventListener('click', () => {
    promptClosure(false);
    closeCase.focus();
  });
  management.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !closePrompt.hidden) cancelClose.click();
  });
  management.addEventListener('toggle', () => {
    if (!management.open) promptClosure(false);
  });
  root.querySelector('[data-confirm-close]').addEventListener('click', () => {
    if (!receipt || receipt.closed || receipt.completed !== receipt.total ||
        closePrompt.hidden || !management.open || alertPanel.hidden) return;
    receipt.closed = true;
    receipt.entries.clear();
    entries.replaceChildren();
    text('change', '');
    text('stage', 'Investigation closed');
    promptClosure(false);
    management.hidden = controls.hidden = controls.disabled = closeCase.disabled = true;
    closed.hidden = false;
    monitoring();
    // Start a separate fictional scenario on the next submission. Leave the
    // completed receipt and any previously delivered notice untouched.
    if (!receipt.draftChanged) {
      form.reset();
      caseInput.value = 'DEMO-A-' + sequence;
    }
    closed.focus();
  });

  function manage() {
    entries.replaceChildren();
    for (const [value, enabled] of receipt.entries) {
      const row = document.createElement('li');
      const address = document.createElement('code');
      address.className = 'so-address';
      address.textContent = value;
      const toggle = document.createElement('button');
      const remove = document.createElement('button');
      toggle.type = remove.type = 'button';
      toggle.textContent = enabled ? 'Pause alerts' : 'Resume alerts';
      remove.textContent = 'Remove';
      toggle.addEventListener('click', () => {
        const next = !receipt.entries.get(value);
        receipt.entries.set(value, next);
        toggle.textContent = next ? 'Pause alerts' : 'Resume alerts';
        monitoring();
        text('change', next ? (receipt.expired ? 'Alerts will resume only if you renew.' : 'Alerts enabled for future checks.') : 'Alerts paused for this address.');
      });
      remove.addEventListener('click', () => {
        receipt.entries.delete(value);
        // A repeated input is one monitored address. Preserve the original quota receipt.
        if (!receipt.draftChanged) {
          addressInput.value = submission().addresses.filter(a => a.value !== value).map(a => a.value).join('\n');
        }
        const focus = row.nextElementSibling?.querySelector('button') || row.previousElementSibling?.querySelector('button');
        row.remove();
        monitoring();
        text('change', 'Address removed from future checks.');
        (focus || root.querySelector('[data-manage] summary')).focus();
      });
      address.id = 'entry-' + entries.children.length;
      toggle.setAttribute('aria-describedby', address.id);
      remove.setAttribute('aria-describedby', address.id);
      row.append(address, toggle, remove);
      entries.append(row);
    }
    monitoring();
  }

  function timeline(later) {
    if (receipt.closed) return;
    if (receipt.limited && later) {
      if (!receipt.entries.size || receipt.expired || receipt.finished) return;
      partnerConsent.disabled = true;
      text('settings-label', 'Partner settings');
      advance.hidden = true;
      if (!receipt.renewed) {
        receipt.expired = true;
        text('stage', 'Day 8 · Authorization expired');
        text('event', 'No check ran on day 8.');
        term.toggleAttribute('data-expired', true);
        text('term', 'Review your entries in Manage watchlist. Renew only if this case still needs monitoring. Paused entries will stay paused.');
        monitoring();
        return;
      }
      receipt.finished = true;
      text('stage', 'Day 9 · New watchlist check');
      text('event', 'The demo ends here. Select Demo setup to try another scenario.');
      const allowed = receipt.entries.get(sample) === true && partnerConsent.checked;
      if (allowed || !receipt.earlier) renderAlert(allowed);
      return;
    }
    receipt.later = later;
    advance.hidden = receipt.limited && !receipt.entries.size;
    renew.hidden = true;
    term.hidden = !receipt.limited || !receipt.entries.size;
    term.removeAttribute('data-expired');
    text('term', receipt.limited ? 'Monitoring is authorized through day 7. It will stop before the day 8 check.' : '');
    text('stage', later ? 'Day 8 · Watchlist check' : 'Day 1 · Watchlist added');
    root.querySelector('[data-scenario]').hidden = receipt.current;
    text('event', receipt.current ? 'The partner has the sample address on day 1.' :
      later ? 'The partner added the sample address on day 8.' : 'On day 8, a partner adds the second sample address.');
    text('settings-label', later ? 'Partner settings · Replay to change' : 'Change the partner’s settings');
    partnerConsent.disabled = later || receipt.current;
    advance.textContent = later ? 'Replay from day 1' : 'Skip to day 8';
    renderAlert((later || receipt.current) && receipt.completed === receipt.total &&
      receipt.entries.get(sample) === true && partnerConsent.checked);
  }
  renew.addEventListener('click', () => {
    if (!receipt?.expired || receipt.closed || !receipt.entries.size || alertPanel.hidden) return;
    receipt.expired = false;
    receipt.renewed = true;
    renew.hidden = true;
    term.removeAttribute('data-expired');
    text('stage', 'Day 8 · Authorization renewed');
    text('term', 'Monitoring is authorized through day 14. Renewal does not repeat missed checks.');
    text('event', 'Run a new check on day 9 with your current alert settings.');
    text('change', '');
    advance.hidden = false;
    advance.textContent = 'Run day 9 check';
    monitoring();
    advance.focus();
  });
  advance.addEventListener('click', () => {
    if (!receipt || receipt.closed || controls.disabled || advance.hidden) return;
    timeline(!receipt.later);
    root.querySelector('[data-alert-status]').focus();
  });

  function scheduleProgress() {
    if (receipt.completed === receipt.total) return;
    completionTimer = setTimeout(() => {
      receipt.completed += 1;
      updateProgress();
      monitoring();
      if (receipt.completed === receipt.total) timeline(false);
      scheduleProgress();
    }, 350);
  }

  for (const info of root.querySelectorAll('.so-info')) {
    const button = info.querySelector('button');
    const tip = info.querySelector('[role=tooltip]');
    let hovered = false;
    let pinned = false;
    let dismissed = false;

    function updateTip() {
      const visible = !dismissed && (hovered || pinned || button.matches(':focus-visible'));
      tip.hidden = !visible;
      button.setAttribute('aria-expanded', String(visible));
    }

    function dismissTip() {
      pinned = false;
      dismissed = true;
      updateTip();
    }

    info.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      hovered = true;
      dismissed = false;
      updateTip();
    });
    info.addEventListener('pointerleave', event => {
      if (event.pointerType === 'touch') return;
      hovered = false;
      updateTip();
    });
    button.addEventListener('focus', () => {
      dismissed = false;
      updateTip();
    });
    button.addEventListener('blur', () => {
      pinned = false;
      updateTip();
    });
    button.addEventListener('click', () => {
      if (pinned) {
        dismissTip();
      } else {
        pinned = true;
        dismissed = false;
        updateTip();
      }
    });
    document.addEventListener('pointerdown', event => {
      if (!tip.hidden && !info.contains(event.target)) dismissTip();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !tip.hidden) dismissTip();
    });
  }

  for (const item of nav) item.addEventListener('click', () => show(item.dataset.screen));
  function editSetup() {
    // Setup can hold a new, unsent case while the last watchlist is still visible.
    if (receipt) receipt.draftChanged = true;
    updateSummary();
  }
  form.addEventListener('input', editSetup);
  // A focus change can commit an earlier edit after a keyboard submission.
  form.addEventListener('change', updateSummary);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const {routing, addresses, recipients} = submission();
    const caseNumber = caseInput.value.trim();
    let problem;
    if (!caseNumber) problem = ['Enter an investigation number.', caseInput];
    else if (!addresses.length) problem = ['Enter at least one sample address.', addressInput];
    else if (addresses.length > 100) problem = ['Use up to 100 address lines in one submission.', addressInput];
    else {
      const invalidAddress = addresses.find(address => !isAddressFormat(address.value));
      if (invalidAddress) {
        problem = ['Check the cryptocurrency address format on line ' + invalidAddress.lineNumber + '.', addressInput];
      } else if (!recipients.length) problem = ['Select at least one agency.', agencies[0]];
    }
    if (problem) {
      error.textContent = problem[0];
      error.hidden = false;
      problem[1].setAttribute('aria-invalid', 'true');
      problem[1].setAttribute('aria-errormessage', error.id);
      problem[1].focus();
      return;
    }

    clearTimeout(completionTimer);
    const requestId = 'SO-DEMO-' + String(sequence++).padStart(4, '0');
    receipt = {agency: recipients[0].dataset.agency, partner: recipients[0].value,
      entries: new Map(addresses.map(a => [a.value, true])), current: current.checked,
      completed: 0, total: recipients.length, closed: false, limited: limited.checked};
    promptClosure(false);
    closed.hidden = true;
    management.hidden = controls.hidden = false;
    text('sample', sample);
    text('change', '');
    partnerConsent.checked = true;
    for (const item of root.querySelectorAll('details')) item.open = false;
    manage();
    timeline(false);
    text('result-id', requestId);
    text('result-agencies', recipients.map(input => input.value).join(', '));
    text('result-case', caseNumber);
    text('result-mode', receipt.limited ? 'Authorized through day 7 at setup' : 'Ongoing watchlist');
    const routingLabel = {
      network: 'Network-wide',
      selected: 'Selected agencies',
    };
    text('result-routing', routingLabel[routing]);
    text('result-quota', addresses.length);
    text('result-quota-remaining', sampleQuota - addresses.length);
    nav[1].disabled = false;
    updateProgress();
    show('receipt');
    nav[1].focus();
    scheduleProgress();
  });
  // A document in the back/forward cache can retain form values and hidden
  // receipt text even with autocomplete disabled. Restore only the fixtures.
  function clearDemo() {
    clearTimeout(completionTimer);
    promptClosure(false);
    closed.hidden = true;
    management.hidden = controls.hidden = false;
    receipt = undefined;
    sequence = 145;
    entries.replaceChildren();
    text('change', '');
    text('active-count', 0);
    text('monitoring', '');
    for (const item of root.querySelectorAll('details')) item.open = false;
    form.reset();
    error.textContent = '';
    for (const field of root.querySelectorAll('[data-page="receipt"] dd, [data-match-notice], [data-alert-status], [data-event]')) {
      field.textContent = '';
    }
    partnerConsent.checked = true;
    nav[1].disabled = true;
    show('intake');
  }
  window.addEventListener('pagehide', clearDemo);
  window.addEventListener('pageshow', event => {
    if (event.persisted) clearDemo();
  });
  updateSummary();
  text('quota-budget', sampleQuota);
  form.querySelector('[type=submit]').disabled = false;
})();

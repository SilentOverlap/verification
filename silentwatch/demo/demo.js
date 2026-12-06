(() => {
  const fields = document.querySelectorAll('#result h3, #result p, #result dl div > *');
  const list = document.querySelector('.wallet-list');
  function render() {
    const first = document.querySelector('input[name="view"]:checked').value === 'investigator';
    const alert = document.querySelector('input[name="scenario"]:checked').value === 'match';
    const local = first ? 'Agency A' : 'Agency B';
    const values = [
      alert ? 'Watchlist alert' : 'No alerts to display.',
      alert ? 'Both investigators have alerts on. ' + local + ' sees its own matching address and the partner agency.'
        : 'Monitoring continues. A quiet watchlist does not reveal whether another agency has the same address.',
      'Local investigation', first ? 'DEMO-A-042' : 'DEMO-B-017',
      alert ? 'Partner agency' : 'Monitoring', alert ? (first ? 'Agency B' : 'Agency A') : 'Active',
    ];
    fields.forEach((field, index) => { field.textContent = values[index]; });
    list.replaceChildren();
    list.hidden = !alert;
    if (alert) {
      const item = document.createElement('li');
      const code = document.createElement('code');
      code.textContent = '0x' + 'b2'.repeat(20);
      item.append(code);
      list.append(item);
    }
  }
  for (const input of document.querySelectorAll('input[name="view"], input[name="scenario"]')) {
    input.addEventListener('change', render);
  }
  render();
})();

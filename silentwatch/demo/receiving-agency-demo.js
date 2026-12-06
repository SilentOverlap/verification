(() => {
  const root = document.getElementById('silentoverlap-receiver');
  const scenarios = document.getElementById('so-sample-scenarios');
  const agencyByKey = {
    harbor: 'Harbor Investigations',
    north: 'North County Cyber Unit',
    west: 'West Ridge Investigations',
  };
  function scene() {
    const match = /^#(harbor|north|west)-(alert|quiet)$/.exec(location.hash);
    root.querySelector('[data-agency-name]').textContent = agencyByKey[match?.[1]] || agencyByKey.harbor;
    scenarios.querySelector(match?.[2] === 'alert' ? '[value=alert]' : '[value=quiet]').checked = true;
    render();
  }
  function render() {
    const show = scenarios.querySelector(':checked').value === 'alert';
    root.querySelector('[data-notice]').hidden = !show;
    root.querySelector('[data-address]').textContent = show ? '0x' + 'b2'.repeat(20) : '';
    root.querySelector('#so-local-result').textContent = show ? 'Watchlist alert from Agency A' : 'No alerts to display.';
  }
  scenarios.addEventListener('change', render);
  window.addEventListener('hashchange', scene);
  scenarios.disabled = false;
  scene();
})();

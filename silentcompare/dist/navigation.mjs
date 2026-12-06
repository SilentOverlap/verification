if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  document.querySelector('[data-home-link]').href = 'http://127.0.0.1:8787/';
}

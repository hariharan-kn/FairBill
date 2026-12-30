// Applies the saved theme before the page draws (Graphite's data-theme).
// Modes: light, dark, or system (follows the device, and keeps following it
// while the page is open). data-theme-mode holds the choice, data-theme the
// colours in use.
(function () {
  var root = document.documentElement;
  root.classList.add('js');
  var dark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var mode = 'system';
  try { mode = localStorage.getItem('graphite-theme') || 'system'; } catch (e) { /* private mode */ }
  if (mode !== 'light' && mode !== 'dark') mode = 'system';
  root.dataset.themeMode = mode;
  function follow() {
    if (root.dataset.themeMode === 'system') root.dataset.theme = dark && dark.matches ? 'dark' : 'light';
  }
  if (mode === 'system') follow(); else root.dataset.theme = mode;
  if (dark && dark.addEventListener) dark.addEventListener('change', follow);
})();

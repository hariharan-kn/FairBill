// Applies the saved light/dark theme before the page draws (Graphite's data-theme).
document.documentElement.classList.add('js');
try {
  document.documentElement.dataset.theme = localStorage.getItem('graphite-theme') || 'light';
} catch (e) {
  document.documentElement.dataset.theme = 'light';
}

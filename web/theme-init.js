// Inicializa el tema antes del primer pintado para evitar destellos (script externo: CSP 'self').
(function () {
  try {
    var raw = localStorage.getItem('labruta_prefs_v1');
    var prefs = raw ? JSON.parse(raw) : {};
    var prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
    var theme = prefs.theme === 'light' || prefs.theme === 'dark' ? prefs.theme : prefersLight ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', theme);
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();

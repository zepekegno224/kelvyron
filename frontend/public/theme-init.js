// Applies the stored or system theme before the first paint. Loaded as an external file so the
// Content Security Policy keeps script-src 'self' (no inline script). Mirrors src/app/theme.tsx.
(function () {
  var pref = 'system';
  try {
    var v = window.localStorage.getItem('bootstrap.theme');
    if (v === 'light' || v === 'dark' || v === 'system') pref = v;
  } catch (e) { /* storage unavailable */ }
  var light = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches;
  var theme = pref === 'system' ? (light ? 'light' : 'dark') : pref;
  var root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
})();

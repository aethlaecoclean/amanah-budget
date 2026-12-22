// Applies the saved light/dark theme on the plain public pages (about, privacy, terms).
try {
  let t = localStorage.getItem('amanah-theme') || 'system';
  if (t === 'system') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
} catch (e) { /* storage blocked: stay light */ }

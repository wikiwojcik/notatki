/* Wersja online: zastępuje most do Electrona (preload.js) zapisem w przeglądarce.
   W aplikacji na komputer window.api już istnieje, więc ten plik nic nie robi. */
(function () {
  if (window.api) return;
  const KEY = 'nzb-data';
  document.documentElement.classList.add('web');

  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(KEY) || 'null');
    } catch {
      return null;
    }
  };

  let saveTimer = null;
  window.api = {
    isWeb: true,
    load: () => Promise.resolve(read() || { notes: [], trash: [] }),
    save: (notes, trash) => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        try {
          localStorage.setItem(KEY, JSON.stringify({ notes, trash: trash || [] }));
        } catch {}
      }, 150);
    },
    setInteractive() {},
    setFocus() {},
    onToggle() {},
    onNewNote() {},
    openLink: (url) => {
      try {
        const u = new URL(String(url));
        if (['http:', 'https:', 'mailto:'].includes(u.protocol)) window.open(u.href, '_blank', 'noopener');
      } catch {}
    },
  };

  document.addEventListener('DOMContentLoaded', () => document.body.classList.add('open'));

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();

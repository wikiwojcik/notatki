const $ = (s) => document.querySelector(s);
const notesEl = $('#notes');
const tpl = $('#noteTpl');
const menu = $('#menu');

let notes = [];
let open = false;
let pinned = false;
let keyOpened = false;
let closeTimer = null;
let interactive = false;

const COLORS = { yellow: '#fff1b8', green: '#d9f2d3', blue: '#d8eafc', pink: '#fbdde6', gray: '#e9e6e1' };

const IS_WEB = !!window.api.isWeb;
let trash = []; // usunięte notatki czekające na wysłanie do chmury
const snap = new Map(); // id -> podpis treści, do wykrywania zmian

/* ---------- zapis ---------- */
const sigOf = (n) => JSON.stringify([n.title || '', n.html || '', n.color || '', n.visible !== false, n.position]);

// oznacz zmienione notatki znacznikiem czasu, usunięte przenieś do kosza
function stamp() {
  const now = Date.now();
  const seen = new Set();
  notes.forEach((n, i) => {
    n.position = i;
    const sig = sigOf(n);
    if (snap.get(n.id) !== sig) {
      n.updatedAt = Math.max(now, (n.updatedAt || 0) + 1);
      n.dirty = true;
      snap.set(n.id, sig);
    }
    seen.add(n.id);
  });
  for (const id of [...snap.keys()]) {
    if (!seen.has(id)) {
      snap.delete(id);
      trash.push({ id, updatedAt: now });
    }
  }
}

function resnap() {
  snap.clear();
  notes.forEach((n) => snap.set(n.id, sigOf(n)));
}

function saveLocal() {
  window.api.save(notes, trash);
}

function persist() {
  stamp();
  saveLocal();
  if (window.Sync) Sync.schedule();
}

function displayName(n) {
  if (n.title && n.title.trim()) return n.title.trim();
  const tmp = document.createElement('div');
  tmp.innerHTML = n.html || '';
  const t = (tmp.textContent || '').trim();
  return t ? t.slice(0, 40) : 'Bez tytułu';
}

/* ---------- otwieranie i chowanie ---------- */
function setInteractive(on) {
  if (on === interactive) return;
  interactive = on;
  window.api.setInteractive(on);
}

function openPanel(fromKey = false) {
  clearTimeout(closeTimer);
  if (open) return;
  open = true;
  keyOpened = fromKey;
  document.body.classList.add('open');
  setInteractive(true);
  window.api.setFocus(true);
}

function closePanel() {
  clearTimeout(closeTimer);
  if (!open || IS_WEB) return;
  open = false;
  keyOpened = false;
  menu.hidden = true;
  document.getElementById('account').hidden = true;
  document.body.classList.remove('open');
  if (document.activeElement) document.activeElement.blur();
  window.api.setFocus(false);
  setInteractive(false);
}

function scheduleClose() {
  if (pinned || keyOpened || !open) return;
  clearTimeout(closeTimer);
  closeTimer = setTimeout(closePanel, 550);
}

document.addEventListener('mousemove', (e) => {
  const overTab = !open && e.target.closest && e.target.closest('#tab');
  const overPanel = open && e.target.closest && e.target.closest('#panel');
  if (overTab) {
    setInteractive(true);
    openPanel();
    return;
  }
  if (overPanel) {
    clearTimeout(closeTimer);
    setInteractive(true);
    return;
  }
  if (open) {
    setInteractive(false);
    scheduleClose();
  } else {
    setInteractive(false);
  }
});
document.addEventListener('mouseleave', () => scheduleClose());

window.api.onToggle((force) => {
  if (force === true) return openPanel(true);
  open ? closePanel() : openPanel(true);
});
window.api.onNewNote(() => {
  openPanel(true);
  addNote();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!menu.hidden) menu.hidden = true;
    else if (!document.getElementById('account').hidden) document.getElementById('account').hidden = true;
    else closePanel();
  }
});

/* ---------- przypięcie ---------- */
$('#btnPin').addEventListener('click', () => {
  pinned = !pinned;
  $('#btnPin').classList.toggle('on', pinned);
});

/* ---------- chowanie panelu ---------- */
$('#btnClose').addEventListener('click', () => {
  pinned = false;
  $('#btnPin').classList.remove('on');
  closePanel();
});

/* ---------- menu widoczności ---------- */
$('#btnMenu').addEventListener('click', (e) => {
  e.stopPropagation();
  menu.hidden = !menu.hidden;
  if (!menu.hidden) renderMenu();
});
document.addEventListener('mousedown', (e) => {
  if (!menu.hidden && !e.target.closest('#menu') && !e.target.closest('#btnMenu')) menu.hidden = true;
});
$('#showAll').addEventListener('click', () => {
  notes.forEach((n) => (n.visible = true));
  persist();
  render();
  renderMenu();
});

let menuDragLi = null;
$('#menuList').addEventListener('dragover', (e) => {
  if (!menuDragLi) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const target = e.target.closest('li[data-id]');
  if (!target || target === menuDragLi) return;
  const r = target.getBoundingClientRect();
  const before = e.clientY < r.top + r.height / 2;
  target.parentNode.insertBefore(menuDragLi, before ? target : target.nextSibling);
});
$('#menuList').addEventListener('drop', (e) => e.preventDefault());

function commitMenuOrder() {
  const ids = [...$('#menuList').querySelectorAll('li[data-id]')].map((x) => x.dataset.id);
  const byId = new Map(notes.map((x) => [x.id, x]));
  const next = ids.map((id) => byId.get(id)).filter(Boolean);
  if (next.length === notes.length && next.some((x, i) => x !== notes[i])) {
    notes = next;
    persist();
    render();
  }
}

/* ---------- przeciąganie palcem (telefon) ---------- */
function touchReorder(container, itemSel, onDone) {
  let item = null;
  let scroller = null;
  let lastY = 0;
  let raf = 0;

  function place(y) {
    const others = [...container.querySelectorAll(itemSel)].filter((x) => x !== item);
    const before = others.find((x) => {
      const r = x.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    if (before) {
      if (item.nextElementSibling !== before) container.insertBefore(item, before);
    } else if (others.length && container.lastElementChild !== item) {
      others[others.length - 1].after(item);
    }
  }

  // przewijanie, gdy palec jest przy krawędzi listy
  function autoScroll() {
    if (!item) return;
    const r = scroller.getBoundingClientRect();
    const edge = 50;
    let dy = 0;
    if (lastY < r.top + edge) dy = -8;
    else if (lastY > r.bottom - edge) dy = 8;
    if (dy) {
      scroller.scrollTop += dy;
      place(lastY);
    }
    raf = requestAnimationFrame(autoScroll);
  }

  container.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return; // myszka używa zwykłego przeciągania
    const grip = e.target.closest('.grip');
    if (!grip) return;
    item = grip.closest(itemSel);
    if (!item) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    scroller = container.closest('.notes, .menu') || container;
    lastY = e.clientY;
    item.classList.add('dragging');
    if (navigator.vibrate) navigator.vibrate(10);
    raf = requestAnimationFrame(autoScroll);
  });
  container.addEventListener('pointermove', (e) => {
    if (!item) return;
    e.preventDefault();
    lastY = e.clientY;
    place(e.clientY);
  });
  const end = () => {
    if (!item) return;
    cancelAnimationFrame(raf);
    item.classList.remove('dragging');
    item = null;
    onDone();
  };
  container.addEventListener('pointerup', end);
  container.addEventListener('pointercancel', end);
}

touchReorder(notesEl, '.note', () => commitOrder());
touchReorder($('#menuList'), 'li[data-id]', () => commitMenuOrder());

function renderMenu() {
  const ul = $('#menuList');
  ul.innerHTML = '';
  notes.forEach((n) => {
    const li = document.createElement('li');
    li.className = n.visible ? '' : 'off';
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = n.visible;
    cb.addEventListener('change', () => {
      n.visible = cb.checked;
      li.className = n.visible ? '' : 'off';
      persist();
      render();
    });
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = COLORS[n.color] || COLORS.yellow;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = displayName(n);
    label.append(cb, dot, name);
    const grip = document.createElement('span');
    grip.className = 'grip';
    grip.draggable = true;
    grip.title = 'Przeciągnij, żeby zmienić kolejność';
    grip.innerHTML = '<svg viewBox="0 0 20 20"><path d="M7.5 5h.01M12.5 5h.01M7.5 10h.01M12.5 10h.01M7.5 15h.01M12.5 15h.01"/></svg>';
    grip.addEventListener('dragstart', (e) => {
      menuDragLi = li;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', n.id);
      requestAnimationFrame(() => li.classList.add('dragging'));
    });
    grip.addEventListener('dragend', () => {
      li.classList.remove('dragging');
      menuDragLi = null;
      commitMenuOrder();
    });
    li.dataset.id = n.id;
    li.append(label, grip);
    ul.append(li);
  });
  if (!notes.length) {
    const li = document.createElement('li');
    li.innerHTML = '<label class="off"><span class="name">Brak notatek</span></label>';
    ul.append(li);
  }
}

/* ---------- notatki ---------- */
function addNote() {
  const n = {
    id: 'n' + Date.now() + Math.random().toString(36).slice(2, 6),
    title: '',
    html: '',
    color: 'yellow',
    visible: true,
  };
  notes.unshift(n);
  persist();
  render();
  const first = notesEl.querySelector('.note .title');
  if (first) first.focus();
}
$('#btnNew').addEventListener('click', addNote);
$('#emptyNew').addEventListener('click', addNote);

function updateToolState(el) {
  const b = el.querySelector('.tool.b');
  const i = el.querySelector('.tool.i');
  b.classList.toggle('active', document.queryCommandState('bold'));
  i.classList.toggle('active', document.queryCommandState('italic'));
}

/* ---------- kolejność (przeciąganie) ---------- */
let dragEl = null;

notesEl.addEventListener('dragover', (e) => {
  if (!dragEl) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const target = e.target.closest('.note');
  if (!target || target === dragEl) return;
  const r = target.getBoundingClientRect();
  const before = e.clientY < r.top + r.height / 2;
  notesEl.insertBefore(dragEl, before ? target : target.nextSibling);
});
notesEl.addEventListener('drop', (e) => e.preventDefault());

// zapisz kolejność z ekranu; schowane notatki zostają na swoich miejscach
function commitOrder() {
  const ids = [...notesEl.querySelectorAll('.note')].map((el) => el.dataset.id);
  const byId = new Map(notes.map((n) => [n.id, n]));
  let k = 0;
  const next = notes.map((n) => (n.visible ? byId.get(ids[k++]) : n));
  if (next.some((n, i) => n !== notes[i])) {
    notes = next;
    persist();
  }
}

/* ---------- linki ---------- */
const URL_RE = /\b((?:https?:\/\/|www\.)[^\s<>"]+)/gi;

function hrefFor(raw) {
  return /^www\./i.test(raw) ? 'https://' + raw : raw;
}

function trimUrl(raw) {
  // nie łap kropki/przecinka/nawiasu na końcu zdania
  let url = raw.replace(/[.,;:!?'"»”]+$/, '');
  if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
  return url;
}

function linkifyTextNode(node) {
  const text = node.nodeValue;
  URL_RE.lastIndex = 0;
  if (!URL_RE.test(text)) return false;
  URL_RE.lastIndex = 0;
  const frag = document.createDocumentFragment();
  let last = 0;
  let m;
  while ((m = URL_RE.exec(text))) {
    const url = trimUrl(m[1]);
    const start = m.index;
    if (start > last) frag.append(text.slice(last, start));
    const a = document.createElement('a');
    a.href = hrefFor(url);
    a.textContent = url;
    frag.append(a);
    last = start + url.length;
    URL_RE.lastIndex = last;
  }
  if (last < text.length) frag.append(text.slice(last));
  node.replaceWith(frag);
  return true;
}

function linkify(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (t) => (t.parentElement.closest('a') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let changed = false;
  nodes.forEach((t) => (changed = linkifyTextNode(t) || changed));
  return changed;
}

// po spacji/enterze: zlinkuj tylko węzeł przed kursorem, kursor zostaje na miejscu
function linkifyAtCaret(root) {
  const sel = window.getSelection();
  if (!sel.rangeCount) return false;
  const range = sel.getRangeAt(0);
  let node = range.startContainer;
  if (node.nodeType !== Node.TEXT_NODE) node = node.childNodes[range.startOffset - 1];
  if (!node || node.nodeType !== Node.TEXT_NODE || !root.contains(node)) {
    return false;
  }
  if (node.parentElement.closest('a')) return false;
  const offset = range.startContainer === node ? range.startOffset : node.nodeValue.length;
  const after = node.splitText(offset);
  const changed = linkifyTextNode(node);
  const r = document.createRange();
  r.setStart(after, 0);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
  return changed;
}

function buildNote(n) {
  const el = tpl.content.firstElementChild.cloneNode(true);
  el.dataset.id = n.id;
  el.dataset.color = n.color || 'yellow';
  const title = el.querySelector('.title');
  const body = el.querySelector('.body');
  title.value = n.title || '';
  body.innerHTML = n.html || '';
  if (linkify(body)) n.html = body.innerHTML;

  // przeciąganie za uchwyt
  const grip = el.querySelector('.grip');
  grip.addEventListener('dragstart', (e) => {
    dragEl = el;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', n.id);
    const r = el.getBoundingClientRect();
    e.dataTransfer.setDragImage(el, e.clientX - r.left, e.clientY - r.top);
    requestAnimationFrame(() => el.classList.add('dragging'));
  });
  grip.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    dragEl = null;
    commitOrder();
  });

  // linki: klik otwiera w przeglądarce, kursor nie wskakuje w link
  body.addEventListener('mousedown', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || e.button !== 0) return;
    e.preventDefault();
    window.api.openLink(a.getAttribute('href'));
  });
  body.addEventListener('click', (e) => {
    if (e.target.closest('a[href]')) e.preventDefault();
  });
  body.addEventListener('blur', () => {
    if (linkify(body)) {
      n.html = body.innerHTML;
      persist();
    }
  });
  body.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'Enter') {
      // zamień URL na link po skończeniu pisania (spacja/enter)
      setTimeout(() => {
        if (linkifyAtCaret(body)) {
          n.html = body.innerHTML;
          persist();
        }
      });
    }
  });

  title.addEventListener('input', () => {
    n.title = title.value;
    persist();
  });
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      body.focus();
    }
  });

  body.addEventListener('input', () => {
    if (body.innerHTML === '<br>') body.innerHTML = '';
    n.html = body.innerHTML;
    persist();
  });
  body.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    document.execCommand('insertText', false, text);
  });
  ['keyup', 'mouseup', 'focus'].forEach((ev) => body.addEventListener(ev, () => updateToolState(el)));

  el.querySelectorAll('[data-cmd]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      if (document.activeElement !== body) body.focus();
      document.execCommand(btn.dataset.cmd);
      n.html = body.innerHTML;
      persist();
      updateToolState(el);
    });
  });

  const swatches = el.querySelectorAll('.swatch');
  const markSwatch = () => swatches.forEach((s) => s.classList.toggle('sel', s.dataset.color === n.color));
  markSwatch();
  swatches.forEach((s) =>
    s.addEventListener('click', () => {
      n.color = s.dataset.color;
      el.dataset.color = n.color;
      markSwatch();
      persist();
    })
  );

  el.querySelector('.tool.hide').addEventListener('click', () => {
    n.visible = false;
    persist();
    render();
  });

  const del = el.querySelector('.tool.del');
  let confirmTimer = null;
  del.addEventListener('click', () => {
    if (del.classList.contains('confirm')) {
      notes = notes.filter((x) => x.id !== n.id);
      persist();
      render();
      return;
    }
    del.classList.add('confirm');
    del.textContent = 'Usunąć?';
    confirmTimer = setTimeout(() => {
      del.classList.remove('confirm');
      del.innerHTML = '<svg viewBox="0 0 20 20"><path d="M5 6h10M8 6V4h4v2M6.5 6l.7 10h5.6l.7-10"/></svg>';
    }, 2500);
  });

  return el;
}

function render() {
  notesEl.innerHTML = '';
  const visible = notes.filter((n) => n.visible);
  visible.forEach((n) => notesEl.append(buildNote(n)));
  const hiddenCount = notes.length - visible.length;
  $('#hiddenBadge').textContent = hiddenCount > 0 ? String(hiddenCount) : '';
  $('#empty').hidden = visible.length > 0 || notes.length === 0;
  if (notes.length === 0) {
    $('#empty').hidden = false;
    $('#empty p').textContent = 'Nie masz jeszcze notatek.';
  } else {
    $('#empty p').textContent = 'Wszystkie notatki są schowane.';
  }
}

/* ---------- konto i synchronizacja ---------- */
const account = $('#account');
let pendingRender = false;

function isEditing() {
  const a = document.activeElement;
  return !!(a && a.closest && a.closest('.note'));
}

notesEl.addEventListener('focusout', () => {
  setTimeout(() => {
    if (pendingRender && !isEditing()) {
      pendingRender = false;
      render();
    }
  });
});

$('#btnSync').addEventListener('click', (e) => {
  e.stopPropagation();
  menu.hidden = true;
  account.hidden = !account.hidden;
});
document.addEventListener('mousedown', (e) => {
  if (!account.hidden && !e.target.closest('#account') && !e.target.closest('#btnSync')) account.hidden = true;
});

function accountMsg(text, isError) {
  const el = $('#accMsg');
  el.textContent = text || '';
  el.classList.toggle('err', !!isError);
}

async function withBusy(btn, fn) {
  const all = account.querySelectorAll('button, input');
  all.forEach((x) => (x.disabled = true));
  try {
    await fn();
  } catch (e) {
    accountMsg(translateError(e), true);
  } finally {
    all.forEach((x) => (x.disabled = false));
  }
}

function translateError(e) {
  const m = (e && e.message) || String(e);
  if (/invalid login credentials/i.test(m)) return 'Zły e-mail albo hasło.';
  if (/could not find the function/i.test(m)) return 'Brakuje SQL widgetu w Supabase (plik supabase-widget.sql).';
  if (/email not confirmed/i.test(m)) return 'Najpierw kliknij link potwierdzający w mailu od Supabase.';
  if (/already registered/i.test(m)) return 'To konto już istnieje — zaloguj się.';
  if (/password should be at least/i.test(m)) return 'Hasło musi mieć co najmniej 6 znaków.';
  if (/signups not allowed/i.test(m)) return 'Zakładanie nowych kont jest wyłączone.';
  if (/failed to fetch|network/i.test(m)) return 'Brak połączenia z internetem.';
  return m;
}

$('#accForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const email = $('#accEmail').value.trim();
  const pass = $('#accPass').value;
  withBusy(null, async () => {
    accountMsg('Loguję…');
    await Sync.signIn(email, pass);
    $('#accPass').value = '';
    accountMsg('');
  });
});
$('#accSignup').addEventListener('click', () => {
  const email = $('#accEmail').value.trim();
  const pass = $('#accPass').value;
  if (!email || !pass) return accountMsg('Wpisz e-mail i hasło.', true);
  withBusy(null, async () => {
    const r = await Sync.signUp(email, pass);
    if (r.confirmed) accountMsg('');
    else accountMsg('Konto założone. Kliknij link w mailu od Supabase, potem wróć tu i zaloguj się.');
  });
});
$('#accSyncNow').addEventListener('click', () => Sync.syncNow());
$('#accLogout').addEventListener('click', () => {
  Sync.signOut();
  accountMsg('Wylogowano. Notatki zostają na tym urządzeniu.');
});

Sync.onStatus((s) => {
  const signedIn = Sync.isSignedIn();
  $('#accOut').hidden = signedIn;
  $('#accIn').hidden = !signedIn;
  $('#accWho').textContent = s.email || '';
  const btn = $('#btnSync');
  btn.dataset.state = signedIn ? s.status : 'off';
  let text = '';
  if (s.status === 'syncing') text = 'Synchronizuję…';
  else if (s.status === 'ok' && s.lastSync)
    text = 'Zsynchronizowano o ' + s.lastSync.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  else if (s.status === 'error') text = 'Błąd: ' + translateError({ message: s.error });
  $('#accStatus').textContent = text;
  $('#accStatus').classList.toggle('err', s.status === 'error');
  if (!signedIn && s.error) accountMsg(s.error, true);
  btn.title = signedIn ? 'Konto i synchronizacja — ' + (text || s.email) : 'Zaloguj się, żeby synchronizować';
});

window.api.load().then((data) => {
  notes = (data && data.notes) || [];
  trash = (data && data.trash) || [];
  const now = Date.now();
  // notatki sprzed synchronizacji: oznacz do wysłania
  notes.forEach((n, i) => {
    if (n.position == null) n.position = i;
    if (!n.updatedAt) {
      n.updatedAt = now;
      n.dirty = true;
    }
  });
  resnap();
  render();
  const params = new URLSearchParams(location.search);
  if (params.has("new") || params.has("note")) history.replaceState(null, "", location.pathname);
  if (IS_WEB && params.has("new")) addNote();
  let wantNote = params.get("note");
  if (wantNote && focusNote(wantNote)) wantNote = null;
  Sync.attach({
    getState: () => ({ notes, trash }),
    onRemoteChange: (changed) => {
      if (changed) resnap();
      saveLocal();
      if (!changed) return;
      if (isEditing()) pendingRender = true;
      else {
        render();
        if (!menu.hidden) renderMenu();
        if (wantNote && focusNote(wantNote)) wantNote = null;
      }
    },
  });
});

/* ---------- widget na Androidzie ---------- */
if (!IS_WEB) $('#accWidget').hidden = true;

async function widgetToken() {
  const t = await Sync.rpc('widget_token', {});
  if (!t || typeof t !== 'string') throw new Error('Brak kodu widgetu — czy SQL widgetu jest w Supabase?');
  return t;
}

$('#accWidgetLink').addEventListener('click', () => {
  withBusy(null, async () => {
    accountMsg('Łączę…');
    const t = await widgetToken();
    accountMsg('Jeśli nic się nie otworzyło: zainstaluj najpierw aplikację „Notatki widget”.');
    location.href = 'notatkiwidget://setup?token=' + encodeURIComponent(t);
  });
});

$('#accWidgetCopy').addEventListener('click', () => {
  withBusy(null, async () => {
    const t = await widgetToken();
    try {
      await navigator.clipboard.writeText(t);
      accountMsg('Skopiowano. Wklej kod w aplikacji „Notatki widget”.');
    } catch {
      accountMsg('Kod widgetu: ' + t);
    }
  });
});

/* ---------- otwarcie konkretnej notatki (z widgetu) ---------- */
function focusNote(id) {
  const el = [...notesEl.querySelectorAll('.note')].find((x) => x.dataset.id === id);
  if (!el) return false;
  const body = el.querySelector('.body');
  el.scrollIntoView({ block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1200);
  body.focus();
  const sel = window.getSelection();
  const r = document.createRange();
  r.selectNodeContents(body);
  r.collapse(false);
  sel.removeAllRanges();
  sel.addRange(r);
  return true;
}

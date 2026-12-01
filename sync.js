/* Synchronizacja notatek z Supabase (wspólna dla aplikacji na komputer i wersji online).
   Zasada: każda notatka ma updatedAt; przy konflikcie wygrywa nowsza wersja.
   Usunięcia trafiają do "trash" i są wysyłane jako deleted=true. */
(function () {
  const SB_URL = 'https://almlayuwocvgbkohxjgy.supabase.co';
  const SB_KEY = 'sb_publishable__u6Dss0eJTK4eIoHcOLJNg_G85EDPVC';
  const SESSION_KEY = 'nzb-session';
  const POLL_MS = 20000;

  let session = null;
  let hooks = null; // { getState, onRemoteChange }
  let running = false;
  let again = false;
  let timer = null;
  let pollTimer = null;
  const listeners = new Set();
  const state = { status: 'off', lastSync: null, error: null };

  try {
    session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  } catch {}

  function saveSession(s) {
    session = s;
    try {
      if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
      else localStorage.removeItem(SESSION_KEY);
    } catch {}
  }

  function setStatus(status, error = null) {
    state.status = status;
    state.error = error;
    if (status === 'ok') state.lastSync = new Date();
    listeners.forEach((fn) => fn({ ...state, email: session && session.email }));
  }

  /* ---------- logowanie ---------- */
  async function authCall(path, body) {
    const res = await fetch(`${SB_URL}/auth/v1/${path}`, {
      method: 'POST',
      headers: { apikey: SB_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = json.msg || json.error_description || json.message || json.error || 'Błąd ' + res.status;
      const err = new Error(msg);
      err.status = res.status;
      err.code = json.error_code || json.code;
      throw err;
    }
    return json;
  }

  function storeTokens(j, email) {
    saveSession({
      access_token: j.access_token,
      refresh_token: j.refresh_token,
      expires_at: Date.now() + (j.expires_in || 3600) * 1000,
      email: (j.user && j.user.email) || email,
    });
  }

  async function signIn(email, password) {
    const j = await authCall('token?grant_type=password', { email, password });
    storeTokens(j, email);
    setStatus('syncing');
    startPolling();
    await syncNow();
  }

  async function signUp(email, password) {
    const j = await authCall('signup', { email, password });
    if (j.access_token) {
      storeTokens(j, email);
      startPolling();
      await syncNow();
      return { confirmed: true };
    }
    return { confirmed: false };
  }

  function signOut() {
    saveSession(null);
    stopPolling();
    setStatus('off');
  }

  async function ensureToken() {
    if (!session) throw new Error('Niezalogowana');
    if (Date.now() < session.expires_at - 60000) return;
    try {
      const j = await authCall('token?grant_type=refresh_token', { refresh_token: session.refresh_token });
      storeTokens(j, session.email);
    } catch (e) {
      if (e.status === 400 || e.status === 401) {
        signOut();
        setStatus('off', 'Sesja wygasła — zaloguj się ponownie.');
      }
      throw e;
    }
  }

  async function rest(method, path, body, extraHeaders = {}) {
    await ensureToken();
    const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: SB_KEY,
        Authorization: 'Bearer ' + session.access_token,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.message || 'Błąd ' + res.status);
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  /* ---------- scalanie ---------- */
  const fromRow = (r) => ({
    id: r.id,
    title: r.title || '',
    html: r.html || '',
    color: r.color || 'yellow',
    visible: r.visible !== false,
    position: r.position || 0,
    updatedAt: Date.parse(r.updated_at),
    dirty: false,
  });

  const toRow = (n) => ({
    id: n.id,
    title: n.title || '',
    html: n.html || '',
    color: n.color || 'yellow',
    visible: n.visible !== false,
    position: n.position || 0,
    deleted: false,
    updated_at: new Date(n.updatedAt).toISOString(),
  });

  // zmienia notes/trash w miejscu; zwraca true, jeśli lokalne notatki się zmieniły
  function merge(notes, trash, rows) {
    const local = new Map(notes.map((n) => [n.id, n]));
    let changed = false;
    for (const r of rows) {
      const ru = Date.parse(r.updated_at);
      const ti = trash.findIndex((t) => t.id === r.id);
      if (ti >= 0) {
        const t = trash[ti];
        if (r.deleted) trash.splice(ti, 1); // usunięta po obu stronach
        else if (ru > t.updatedAt) {
          // ktoś edytował po naszym usunięciu — przywróć
          trash.splice(ti, 1);
          notes.push(fromRow(r));
          changed = true;
        }
        continue;
      }
      const l = local.get(r.id);
      if (r.deleted) {
        if (l && !(l.dirty && l.updatedAt > ru)) {
          notes.splice(notes.indexOf(l), 1);
          changed = true;
        }
        continue;
      }
      if (!l) {
        notes.push(fromRow(r));
        changed = true;
      } else if (ru > (l.updatedAt || 0)) {
        Object.assign(l, fromRow(r));
        changed = true;
      } else if (ru === l.updatedAt) {
        l.dirty = false;
      }
    }
    if (changed) notes.sort((a, b) => (a.position || 0) - (b.position || 0));
    return changed;
  }

  /* ---------- pętla synchronizacji ---------- */
  async function syncNow() {
    if (!session || !hooks) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    setStatus('syncing');
    try {
      const rows = await rest('GET', 'notes?select=*');
      const { notes, trash } = hooks.getState();
      const changed = merge(notes, trash, rows);

      const dirty = notes.filter((n) => n.dirty);
      const sentTrash = trash.slice();
      const payload = dirty.map(toRow).concat(
        sentTrash.map((t) => ({ id: t.id, deleted: true, updated_at: new Date(t.updatedAt).toISOString() }))
      );
      if (payload.length) {
        // PostgREST wymaga tych samych kluczy w każdym wierszu
        const keys = ['id', 'title', 'html', 'color', 'visible', 'position', 'deleted', 'updated_at'];
        const full = payload.map((p) => Object.fromEntries(keys.map((k) => [k, k in p ? p[k] : defaults[k]])));
        await rest('POST', 'notes?on_conflict=id', full, {
          Prefer: 'resolution=merge-duplicates,return=minimal',
        });
        const sent = new Map(dirty.map((n) => [n.id, n.updatedAt]));
        notes.forEach((n) => {
          if (sent.get(n.id) === n.updatedAt) n.dirty = false;
        });
        sentTrash.forEach((t) => {
          const i = trash.indexOf(t);
          if (i >= 0) trash.splice(i, 1);
        });
      }
      hooks.onRemoteChange(changed);
      setStatus('ok');
    } catch (e) {
      console.error('Synchronizacja', e);
      if (session) setStatus('error', e.message || String(e));
    } finally {
      running = false;
      if (again) {
        again = false;
        syncNow();
      }
    }
  }

  const defaults = { title: '', html: '', color: 'yellow', visible: false, position: 0, deleted: false };

  function schedule(delay = 1500) {
    if (!session) return;
    clearTimeout(timer);
    timer = setTimeout(syncNow, delay);
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!document.hidden) syncNow();
    }, POLL_MS);
  }
  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncNow();
  });
  window.addEventListener('focus', () => syncNow());
  window.addEventListener('online', () => syncNow());

  window.Sync = {
    attach(h) {
      hooks = h;
      if (session) {
        startPolling();
        syncNow();
      }
    },
    schedule,
    rpc: (fn, args) => rest('POST', 'rpc/' + fn, args || {}),
    syncNow,
    signIn,
    signUp,
    signOut,
    isSignedIn: () => !!session,
    email: () => session && session.email,
    onStatus(fn) {
      listeners.add(fn);
      fn({ ...state, email: session && session.email });
    },
  };
})();

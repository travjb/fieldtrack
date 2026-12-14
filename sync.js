// Uploads unsynced sightings to Supabase using its REST API (no library needed).
// The phone is always the source of truth: sightings are saved locally first,
// and this pushes anything not yet confirmed whenever it gets the chance.
const Sync = (() => {
  const SESSION_KEY = 'fieldtrack-session';
  const BATCH = 200;

  let session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  let busy = false;
  let lastError = null;
  let lastSync = Number(localStorage.getItem('fieldtrack-last-sync')) || null;
  const listeners = [];

  const configured = () =>
    typeof SUPABASE_URL === 'string' && !SUPABASE_URL.includes('YOUR-PROJECT') &&
    typeof SUPABASE_KEY === 'string' && !SUPABASE_KEY.includes('YOUR-');

  function emit() { listeners.forEach((fn) => fn()); }

  function saveSession(s) {
    session = s;
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  }

  // ---- Auth -------------------------------------------------------------
  async function tokenRequest(grant, body) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=${grant}`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error_description || data.msg || data.message || `Sign-in failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    saveSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + data.expires_in * 1000,
      email: data.user?.email || session?.email,
    });
  }

  async function accessToken(forceRefresh = false) {
    if (!session) throw new Error('Not signed in');
    if (forceRefresh || Date.now() > session.expires_at - 60_000) {
      try {
        await tokenRequest('refresh_token', { refresh_token: session.refresh_token });
      } catch (err) {
        // A 4xx means the login itself is no longer valid; a network error just means try later.
        if (err.status >= 400 && err.status < 500) {
          saveSession(null);
          emit();
          throw new Error('Your login expired. Please sign in again.');
        }
        throw err;
      }
    }
    return session.access_token;
  }

  // ---- Upload -----------------------------------------------------------
  const toRow = (s) => ({
    id: s.uuid,
    observed_at: s.timestamp,
    lat: s.lat,
    lon: s.lon,
    accuracy_m: s.accuracy ?? null,
    species: s.species,
    tag: s.tag || '',
    count: s.count,
    notes: s.notes || '',
    deleted: !!s.deleted,
  });

  async function upload(rows, forceRefresh = false) {
    return fetch(`${SUPABASE_URL}/rest/v1/sightings?on_conflict=id`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${await accessToken(forceRefresh)}`,
        'Content-Type': 'application/json',
        // Upsert: re-sending a sighting updates it instead of duplicating it.
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(rows),
    });
  }

  async function run() {
    if (busy || !configured() || !session || !navigator.onLine) return;
    busy = true;
    emit();
    try {
      const pending = (await DB.all()).filter((s) => !s.synced);
      for (let i = 0; i < pending.length; i += BATCH) {
        const chunk = pending.slice(i, i + BATCH);
        const rows = chunk.map(toRow);
        let res = await upload(rows);
        if (res.status === 401) res = await upload(rows, true);
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.message || `Server error ${res.status}`);
        }
        await DB.markSynced(chunk);
      }
      lastError = null;
      lastSync = Date.now();
      localStorage.setItem('fieldtrack-last-sync', String(lastSync));
    } catch (err) {
      lastError = err instanceof TypeError
        ? "Couldn't reach the server — will retry automatically."
        : err.message;
    } finally {
      busy = false;
      emit();
    }
  }

  return {
    configured,
    run,
    get busy() { return busy; },
    get signedIn() { return !!session; },
    get email() { return session?.email; },
    get lastError() { return lastError; },
    get lastSync() { return lastSync; },
    onChange: (fn) => listeners.push(fn),

    async signIn(email, password) {
      await tokenRequest('password', { email, password });
      lastError = null;
      emit();
      run();
    },

    async signOut() {
      const token = session?.access_token;
      saveSession(null);
      emit();
      if (token) {
        fetch(`${SUPABASE_URL}/auth/v1/logout`, {
          method: 'POST',
          headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` },
        }).catch(() => {});
      }
    },
  };
})();
